/**
 * @file 首屏原生 WebGPU 视觉画布的 10 种三维程序化粒子形态与 10 套光子光谱定义。
 * 纯数学几何生成器（零外部依赖、零 DOM 依赖），启动阶段一次性生成 10 份紧凑 Float32Array
 * 上传至 GPU 顶点缓冲，运行时通过双缓冲槽在 WGSL 顶点着色器中实现任意形态间 60 FPS 丝滑变形。
 */

/** 首屏 10 种程序化三维粒子形态标识。 */
export type HeroShapeId =
  | 'orbital-globe'
  | 'terrain-wave'
  | 'city-matrix'
  | 'quantum-torus'
  | 'double-helix'
  | 'spiral-galaxy'
  | 'geodesic-crystal'
  | 'gravity-vortex'
  | 'saturn-rings'
  | 'mobius-ribbon';

/** 首屏 10 套光子光谱色系标识。 */
export type HeroPaletteId =
  | 'aurora-cyan'
  | 'quantum-violet'
  | 'solar-amber'
  | 'emerald-matrix'
  | 'crimson-nova'
  | 'electric-cobalt'
  | 'rose-plasma'
  | 'glacier-mint'
  | 'ultraviolet-gold'
  | 'cyber-coral';

/** 单个三维粒子形态元数据。 */
export interface HeroShapeMeta {
  /** 唯一形态标识。 */
  readonly id: HeroShapeId;
  /** 中文展示名。 */
  readonly labelZh: string;
  /** 英文展示名。 */
  readonly labelEn: string;
  /** 该形态推荐的默认俯仰角（弧度）。 */
  readonly idealPitch: number;
  /** 该形态推荐的自转角速度（弧度/秒）。 */
  readonly spinSpeed: number;
  /** 是否在激活该形态时叠加全球经纬环与城市飞弧线网。 */
  readonly showOrbitalArcs: boolean;
}

/** 单个光子光谱配色定义。 */
export interface HeroPaletteMeta {
  /** 唯一光谱标识。 */
  readonly id: HeroPaletteId;
  /** 中文名称。 */
  readonly labelZh: string;
  /** 英文名称。 */
  readonly labelEn: string;
  /** 界面指示点使用的 CSS 十六进制主色。 */
  readonly accentHex: string;
  /** 主发光色 RGB（归一化 [0, 1]）。 */
  readonly primary: readonly [number, number, number];
  /** 辅色/星云底晕 RGB（归一化 [0, 1]）。 */
  readonly secondary: readonly [number, number, number];
  /** 高光信标/冲击波色 RGB（归一化 [0, 1]）。 */
  readonly highlight: readonly [number, number, number];
}

/** 主体雕塑实例化粒子数量（64×64 = 4,096）。 */
export const SCULPTURE_GRID_N = 64;
export const SCULPTURE_PARTICLE_COUNT = SCULPTURE_GRID_N * SCULPTURE_GRID_N;

/** 全宽深空视差背景微光星尘数量（铺满左中右整幅画布，消除宽屏左侧留空）。 */
export const AMBIENT_STAR_COUNT = 1024;

/** 总实时 WebGPU 渲染粒子数。 */
export const TOTAL_HERO_PARTICLES = SCULPTURE_PARTICLE_COUNT + AMBIENT_STAR_COUNT;

/** 10 种三维粒子形态元数据表。 */
export const HERO_SHAPES: readonly HeroShapeMeta[] = [
  { id: 'orbital-globe', labelZh: '全息星云球', labelEn: 'Orbital Globe', idealPitch: 0.22, spinSpeed: 0.24, showOrbitalArcs: true },
  { id: 'terrain-wave', labelZh: '数字地形波场', labelEn: 'Terrain Wave', idealPitch: 0.56, spinSpeed: 0.16, showOrbitalArcs: false },
  { id: 'city-matrix', labelZh: '城市立体光柱阵', labelEn: 'City Matrix', idealPitch: 0.54, spinSpeed: 0.17, showOrbitalArcs: false },
  { id: 'quantum-torus', labelZh: '量子环面星环', labelEn: 'Quantum Torus', idealPitch: 0.42, spinSpeed: 0.28, showOrbitalArcs: false },
  { id: 'double-helix', labelZh: '时空双螺旋', labelEn: 'Double Helix', idealPitch: 0.24, spinSpeed: 0.34, showOrbitalArcs: false },
  { id: 'spiral-galaxy', labelZh: '旋臂星系盘', labelEn: 'Spiral Galaxy', idealPitch: 0.68, spinSpeed: 0.22, showOrbitalArcs: false },
  { id: 'geodesic-crystal', labelZh: '测地多面晶格', labelEn: 'Geodesic Crystal', idealPitch: 0.32, spinSpeed: 0.27, showOrbitalArcs: false },
  { id: 'gravity-vortex', labelZh: '引力漩涡场', labelEn: 'Gravity Vortex', idealPitch: 0.58, spinSpeed: 0.30, showOrbitalArcs: false },
  { id: 'saturn-rings', labelZh: '土星轨道光环', labelEn: 'Saturn Rings', idealPitch: 0.48, spinSpeed: 0.21, showOrbitalArcs: false },
  { id: 'mobius-ribbon', labelZh: '莫比乌斯拓扑带', labelEn: 'Mobius Ribbon', idealPitch: 0.36, spinSpeed: 0.26, showOrbitalArcs: false },
];

/** 10 套精选光子色系表（保证在深空背景下均具备高辨识度与科技高级感）。 */
export const HERO_PALETTES: readonly HeroPaletteMeta[] = [
  {
    id: 'aurora-cyan',
    labelZh: '深海极光青',
    labelEn: 'Aurora Cyan',
    accentHex: '#00e5ff',
    primary: [0.0, 0.90, 1.0],
    secondary: [0.36, 0.40, 0.96],
    highlight: [0.98, 0.68, 0.16],
  },
  {
    id: 'quantum-violet',
    labelZh: '量子星云紫',
    labelEn: 'Quantum Violet',
    accentHex: '#a855f7',
    primary: [0.68, 0.40, 1.0],
    secondary: [0.06, 0.80, 0.96],
    highlight: [0.98, 0.46, 0.74],
  },
  {
    id: 'solar-amber',
    labelZh: '日冕脉冲琥珀',
    labelEn: 'Solar Amber',
    accentHex: '#f59e0b',
    primary: [1.0, 0.68, 0.16],
    secondary: [0.95, 0.28, 0.44],
    highlight: [0.22, 0.92, 0.98],
  },
  {
    id: 'emerald-matrix',
    labelZh: '翠影矩阵绿',
    labelEn: 'Emerald Matrix',
    accentHex: '#10b981',
    primary: [0.10, 0.92, 0.62],
    secondary: [0.04, 0.62, 0.88],
    highlight: [0.76, 0.98, 0.32],
  },
  {
    id: 'crimson-nova',
    labelZh: '超新星绯红',
    labelEn: 'Crimson Nova',
    accentHex: '#fb7185',
    primary: [0.99, 0.40, 0.54],
    secondary: [0.54, 0.34, 0.96],
    highlight: [0.99, 0.78, 0.24],
  },
  {
    id: 'electric-cobalt',
    labelZh: '电光钴蓝',
    labelEn: 'Electric Cobalt',
    accentHex: '#38bdf8',
    primary: [0.24, 0.64, 1.0],
    secondary: [0.10, 0.88, 0.95],
    highlight: [0.80, 0.56, 1.0],
  },
  {
    id: 'rose-plasma',
    labelZh: '玫瑰等离子',
    labelEn: 'Rose Plasma',
    accentHex: '#ec4899',
    primary: [0.94, 0.32, 0.68],
    secondary: [0.38, 0.42, 0.96],
    highlight: [0.22, 0.94, 0.82],
  },
  {
    id: 'glacier-mint',
    labelZh: '冰川薄荷光',
    labelEn: 'Glacier Mint',
    accentHex: '#2dd4bf',
    primary: [0.20, 0.92, 0.82],
    secondary: [0.24, 0.58, 0.96],
    highlight: [0.99, 0.88, 0.48],
  },
  {
    id: 'ultraviolet-gold',
    labelZh: '紫外流金',
    labelEn: 'Ultraviolet Gold',
    accentHex: '#c084fc',
    primary: [0.60, 0.36, 0.98],
    secondary: [0.96, 0.66, 0.16],
    highlight: [0.28, 0.92, 1.0],
  },
  {
    id: 'cyber-coral',
    labelZh: '赛博珊瑚焰',
    labelEn: 'Cyber Coral',
    accentHex: '#fb923c',
    primary: [0.99, 0.56, 0.24],
    secondary: [0.86, 0.36, 0.96],
    highlight: [0.16, 0.94, 0.96],
  },
];

/**
 * 确定性伪随机哈希（用于粒子分布和晶格采样，避免每次刷新闪烁）。
 *
 * @param n - 整数索引
 * @param salt - 盐值
 * @returns [0, 1) 区间浮点数
 */
function hash01(n: number, salt: number): number {
  const v = Math.sin(n * 12.9898 + salt * 78.233) * 43758.5453;
  return v - Math.floor(v);
}

/**
 * 单位球面程序化大陆与城市信标权重采样。
 *
 * @param x - 球面 X
 * @param y - 球面 Y
 * @param z - 球面 Z
 * @returns [0, 1] 归一化权重（>= 0.92 触发高光信标）
 */
function sampleLandWeight(x: number, y: number, z: number): number {
  const n1 = Math.sin(x * 3.1 + z * 2.2) * Math.cos(y * 2.8 - x * 1.7);
  const n2 = Math.sin(z * 5.7 - y * 4.1) * Math.cos(x * 4.9 + y * 2.3) * 0.55;
  const n3 = Math.cos((x - z) * 9.3 + y * 7.1) * 0.25;
  const raw = (n1 + n2 + n3) * 0.5 + 0.5;
  const shaped = Math.max(0, Math.min(1, (raw - 0.34) * 1.72));
  return shaped > 0.85 ? 0.96 : shaped;
}

/** 正二十面体顶点与边索引表（用于构建清晰的测地多面晶格）。 */
const PHI = (1 + Math.sqrt(5)) / 2;
const ICO_RAW: readonly (readonly [number, number, number])[] = [
  [-1, PHI, 0], [1, PHI, 0], [-1, -PHI, 0], [1, -PHI, 0],
  [0, -1, PHI], [0, 1, PHI], [0, -1, -PHI], [0, 1, -PHI],
  [PHI, 0, -1], [PHI, 0, 1], [-PHI, 0, -1], [-PHI, 0, 1],
];
const ICO_VERTS: readonly (readonly [number, number, number])[] = ICO_RAW.map(([x, y, z]) => {
  const len = Math.hypot(x, y, z);
  return [x / len, y / len, z / len];
});
const ICO_EDGES: readonly (readonly [number, number])[] = (() => {
  const edges: [number, number][] = [];
  for (let i = 0; i < ICO_VERTS.length; i++) {
    for (let j = i + 1; j < ICO_VERTS.length; j++) {
      const a = ICO_VERTS[i]!;
      const b = ICO_VERTS[j]!;
      const dist = Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
      // 正二十面体相邻顶点在单位球上弦长约为 1.0515
      if (dist < 1.15) edges.push([i, j]);
    }
  }
  return edges;
})();

/**
 * 生成指定形态的 4,096 粒子位置与特征权重缓冲（每粒子 4 个 float: x, y, z, weight）。
 *
 * @param shapeId - 目标三维形态标识
 * @returns 长度为 SCULPTURE_PARTICLE_COUNT * 4 的 Float32Array
 * @example const buf = buildHeroShapeBuffer('quantum-torus');
 * @stability internal
 */
export function buildHeroShapeBuffer(shapeId: HeroShapeId): Float32Array {
  const data = new Float32Array(SCULPTURE_PARTICLE_COUNT * 4);
  const goldenAngle = Math.PI * (3 - Math.sqrt(5));

  for (let i = 0; i < SCULPTURE_PARTICLE_COUNT; i++) {
    const o = i * 4;
    const t = i / (SCULPTURE_PARTICLE_COUNT - 1);
    const row = Math.floor(i / SCULPTURE_GRID_N);
    const col = i % SCULPTURE_GRID_N;
    const u = col / (SCULPTURE_GRID_N - 1) - 0.5; // [-0.5, 0.5]
    const v = row / (SCULPTURE_GRID_N - 1) - 0.5; // [-0.5, 0.5]

    let x = 0;
    let y = 0;
    let z = 0;
    let w = 0.5;

    switch (shapeId) {
      case 'orbital-globe': {
        const yS = 1 - t * 2;
        const rY = Math.sqrt(Math.max(0, 1 - yS * yS));
        const theta = goldenAngle * i;
        const gx = Math.cos(theta) * rY;
        const gz = Math.sin(theta) * rY;
        const land = sampleLandWeight(gx, yS, gz);
        const radius = 1.06 * (1 + land * 0.045);
        x = gx * radius;
        y = yS * radius;
        z = gz * radius;
        w = land;
        break;
      }

      case 'terrain-wave': {
        const tx = u * 2.85;
        const tz = v * 2.85;
        const wave1 = Math.sin(tx * 2.2) * Math.cos(tz * 2.0) * 0.36;
        const wave2 = Math.sin((tx + tz) * 3.8) * 0.14;
        const ridge = (1 - Math.abs(Math.sin(tx * 1.65 - tz * 1.45))) * 0.44;
        const radial = Math.max(0.25, 1.1 - Math.hypot(u, v) * 1.15);
        const elev = (wave1 + wave2 + ridge) * radial - 0.24;
        x = tx;
        y = elev;
        z = tz;
        // 山脊与高程等高带高光
        const contour = Math.abs(Math.sin((elev + 0.6) * 18));
        w = Math.min(1, Math.max(0.15, (elev + 0.45) * 0.9 + (contour > 0.9 ? 0.35 : 0)));
        break;
      }

      case 'city-matrix': {
        // 10×10 建筑地块，每个地块生成多层立体发光楼体与顶冠信标
        const bx = Math.floor((u + 0.5) * 10);
        const bz = Math.floor((v + 0.5) * 10);
        const cellH = hash01(bx * 31 + bz * 17, 3.1);
        const centerBoost = Math.max(0.18, 1.0 - Math.hypot(u, v) * 1.38);
        const maxTower = 0.25 + cellH * 1.32 * centerBoost;
        const layerFrac = hash01(i, 7.7);
        const isRoof = layerFrac > 0.86;
        x = u * 2.75;
        z = v * 2.75;
        y = -0.62 + (isRoof ? maxTower : maxTower * layerFrac);
        w = isRoof ? 0.96 : Math.min(0.85, 0.25 + layerFrac * 0.65);
        break;
      }

      case 'quantum-torus': {
        // 编织感 3D 环面 + 内部 (3, 5) 能量结丝带
        if (i < SCULPTURE_PARTICLE_COUNT * 0.72) {
          const a = (i / (SCULPTURE_PARTICLE_COUNT * 0.72)) * Math.PI * 2 * 38;
          const b = (i / (SCULPTURE_PARTICLE_COUNT * 0.72)) * Math.PI * 2;
          const majorR = 0.86;
          const minorR = 0.36 + 0.05 * Math.sin(b * 6);
          const ringR = majorR + minorR * Math.cos(a);
          x = ringR * Math.cos(b);
          y = minorR * Math.sin(a) * 1.15;
          z = ringR * Math.sin(b);
          w = 0.35 + 0.55 * (0.5 + 0.5 * Math.sin(a * 2 + b * 3));
        } else {
          const p = ((i - SCULPTURE_PARTICLE_COUNT * 0.72) / (SCULPTURE_PARTICLE_COUNT * 0.28)) * Math.PI * 2 * 3;
          const rKnot = 0.88 + 0.30 * Math.cos(5 * p);
          x = rKnot * Math.cos(3 * p);
          y = 0.38 * Math.sin(5 * p);
          z = rKnot * Math.sin(3 * p);
          w = 0.95;
        }
        break;
      }

      case 'double-helix': {
        // 双链螺旋 + 中央光子桥接横档
        const ratio = i / SCULPTURE_PARTICLE_COUNT;
        if (ratio < 0.76) {
          const strand = i % 2;
          const sT = ratio / 0.76;
          const turns = sT * Math.PI * 6.2;
          const jitter = (hash01(i, 2.3) - 0.5) * 0.09;
          const radius = 0.62 + jitter;
          const angle = turns + strand * Math.PI;
          const hy = (sT - 0.5) * 2.35;
          // 轻微斜倾增强三维构图张力
          const rx = Math.cos(angle) * radius;
          const rz = Math.sin(angle) * radius;
          const tilt = 0.32;
          x = rx * Math.cos(tilt) - hy * Math.sin(tilt);
          y = rx * Math.sin(tilt) + hy * Math.cos(tilt);
          z = rz;
          w = strand === 0 ? 0.86 : 0.62;
        } else {
          // 24 根水平光子桥接横档
          const rungIdx = Math.floor(((ratio - 0.76) / 0.24) * 24);
          const along = hash01(i, 5.9) * 2 - 1; // [-1, 1]
          const sT = (rungIdx + 0.5) / 24;
          const turns = sT * Math.PI * 6.2;
          const hy = (sT - 0.5) * 2.25;
          const rx = Math.cos(turns) * 0.60 * along;
          const rz = Math.sin(turns) * 0.60 * along;
          const tilt = 0.32;
          x = rx * Math.cos(tilt) - hy * Math.sin(tilt);
          y = rx * Math.sin(tilt) + hy * Math.cos(tilt);
          z = rz;
          w = 0.96;
        }
        break;
      }

      case 'spiral-galaxy': {
        // 四旋臂对数星系盘 + 明亮核球
        const armCount = 4;
        const arm = i % armCount;
        const rFrac = Math.pow(hash01(i, 1.9), 0.78);
        const radius = 0.05 + rFrac * 1.48;
        const spin = radius * 3.15;
        const spread = (hash01(i, 4.7) - 0.5) * (0.28 + rFrac * 0.45);
        const angle = (arm / armCount) * Math.PI * 2 + spin + spread;
        const bulge = Math.exp(-radius * 2.4) * 0.42;
        const thickness = (hash01(i, 8.3) - 0.5) * (0.08 + bulge);
        x = Math.cos(angle) * radius;
        y = thickness;
        z = Math.sin(angle) * radius;
        w = radius < 0.34 ? 0.96 : Math.max(0.22, 1.0 - rFrac * 0.72);
        break;
      }

      case 'geodesic-crystal': {
        // 80% 分布于正二十面体清晰棱线 + 20% 悬浮发光内核菱体
        if (i < SCULPTURE_PARTICLE_COUNT * 0.78) {
          const edge = ICO_EDGES[i % ICO_EDGES.length]!;
          const va = ICO_VERTS[edge[0]]!;
          const vb = ICO_VERTS[edge[1]]!;
          const seg = hash01(i, 6.4);
          const shell = i % 5 === 0 ? 0.76 : 1.18;
          const px = (va[0] + (vb[0] - va[0]) * seg) * shell;
          const py = (va[1] + (vb[1] - va[1]) * seg) * shell;
          const pz = (va[2] + (vb[2] - va[2]) * seg) * shell;
          x = px;
          y = py;
          z = pz;
          // 靠近顶点处发高光
          const nearVertex = Math.min(seg, 1 - seg) < 0.08;
          w = nearVertex ? 0.96 : shell > 1 ? 0.72 : 0.45;
        } else {
          // 内部全息核心球
          const yS = 1 - ((i - SCULPTURE_PARTICLE_COUNT * 0.78) / (SCULPTURE_PARTICLE_COUNT * 0.22)) * 2;
          const rY = Math.sqrt(Math.max(0, 1 - yS * yS));
          const theta = goldenAngle * i;
          x = Math.cos(theta) * rY * 0.42;
          y = yS * 0.42;
          z = Math.sin(theta) * rY * 0.42;
          w = 0.94;
        }
        break;
      }

      case 'gravity-vortex': {
        // 爱因斯坦时空引力漏斗 + 同心能量环波
        const rNorm = Math.sqrt(hash01(i, 3.7)); // 均匀盘面密度
        const radius = 0.16 + rNorm * 1.38;
        const spiralAngle = i * 0.115 + (1.4 / radius) * 1.25;
        const wellDepth = -0.92 / (radius + 0.34) + 0.78;
        const ripple = Math.sin(radius * 13.0) * 0.04;
        x = Math.cos(spiralAngle) * radius;
        y = wellDepth + ripple;
        z = Math.sin(spiralAngle) * radius;
        w = radius < 0.36 ? 0.96 : Math.max(0.24, 0.95 - rNorm * 0.65);
        break;
      }

      case 'saturn-rings': {
        // 42% 中心行星球 + 58% 宽幅卡西尼缝星环带
        if (i < SCULPTURE_PARTICLE_COUNT * 0.42) {
          const frac = i / (SCULPTURE_PARTICLE_COUNT * 0.42);
          const yS = 1 - frac * 2;
          const rY = Math.sqrt(Math.max(0, 1 - yS * yS));
          const theta = goldenAngle * i;
          const rCore = 0.56;
          x = Math.cos(theta) * rY * rCore;
          y = yS * rCore * 0.92; // 轻微扁率
          z = Math.sin(theta) * rY * rCore;
          w = 0.65 + 0.30 * Math.abs(Math.sin(yS * 7.5));
        } else {
          const rf = hash01(i, 9.2);
          // 留出卡西尼缝（0.96–1.05 区间空隙）
          const ringR = rf < 0.42 ? 0.74 + (rf / 0.42) * 0.24 : 1.07 + ((rf - 0.42) / 0.58) * 0.46;
          const angle = hash01(i, 4.1) * Math.PI * 2;
          const thickness = (hash01(i, 2.8) - 0.5) * 0.032;
          // 行星环微倾角增强立体透视
          const rx = Math.cos(angle) * ringR;
          const rz = Math.sin(angle) * ringR;
          const tilt = 0.26;
          x = rx;
          y = thickness * Math.cos(tilt) - rz * Math.sin(tilt);
          z = thickness * Math.sin(tilt) + rz * Math.cos(tilt);
          w = rf > 0.85 || Math.abs(ringR - 0.96) < 0.03 ? 0.95 : 0.48 + 0.32 * Math.sin(ringR * 22);
        }
        break;
      }

      case 'mobius-ribbon': {
        // 连续半扭转 3D 莫比乌斯拓扑带，双边缘高亮光子轨
        const theta = (col / SCULPTURE_GRID_N) * Math.PI * 2;
        const halfW = (row / (SCULPTURE_GRID_N - 1) - 0.5) * 0.86;
        const majorR = 0.94;
        const twist = theta * 0.5;
        const rLocal = majorR + halfW * Math.cos(twist);
        x = rLocal * Math.cos(theta);
        y = halfW * Math.sin(twist) * 1.45;
        z = rLocal * Math.sin(theta);
        const edgeDist = Math.abs(row / (SCULPTURE_GRID_N - 1) - 0.5) * 2;
        w = edgeDist > 0.86 ? 0.96 : 0.32 + 0.52 * edgeDist;
        break;
      }
    }

    data[o + 0] = x;
    data[o + 1] = y;
    data[o + 2] = z;
    data[o + 3] = w;
  }

  return data;
}

/**
 * 构建每个雕塑粒子的固定随机相位与变形延迟缓冲（vec4: phase, morphDelay, sizeJitter, swirlSign）。
 *
 * @returns 长度为 SCULPTURE_PARTICLE_COUNT * 4 的 Float32Array
 * @stability internal
 */
export function buildParticleSeedBuffer(): Float32Array {
  const data = new Float32Array(SCULPTURE_PARTICLE_COUNT * 4);
  for (let i = 0; i < SCULPTURE_PARTICLE_COUNT; i++) {
    const o = i * 4;
    data[o + 0] = hash01(i, 11.3) * Math.PI * 2;
    data[o + 1] = hash01(i, 19.7); // [0, 1] 粒子错峰飞跃延迟
    data[o + 2] = 0.72 + hash01(i, 29.1) * 0.62;
    data[o + 3] = i % 2 === 0 ? 1.0 : -1.0;
  }
  return data;
}

/**
 * 构建铺满整幅视口（包含超宽屏左侧区域）的 1,024 颗深空视差背景粒子缓冲。
 * 每粒子 4 个 float: ndcX [-1.15, 1.15], ndcY [-1.08, 1.08], depth [0.2, 1.0], phase [0, 2π]。
 *
 * @returns 长度为 AMBIENT_STAR_COUNT * 4 的 Float32Array
 * @stability internal
 */
export function buildAmbientStarBuffer(): Float32Array {
  const data = new Float32Array(AMBIENT_STAR_COUNT * 4);
  for (let i = 0; i < AMBIENT_STAR_COUNT; i++) {
    const o = i * 4;
    // 略微增强左侧与全域均匀分布，确保超宽屏左侧也有丰富深空星尘与微光流动
    const rx = hash01(i, 41.3);
    const ry = hash01(i, 53.7);
    const depth = 0.22 + hash01(i, 67.1) * 0.78;
    const phase = hash01(i, 79.9) * Math.PI * 2;
    data[o + 0] = rx * 2.30 - 1.15;
    data[o + 1] = ry * 2.16 - 1.08;
    data[o + 2] = depth;
    data[o + 3] = phase;
  }
  return data;
}

/**
 * 创建洗牌袋（Fisher-Yates Shuffle Bag）随机索引生成器，确保一轮内所有元素无重复随机出现，
 * 且跨轮次首项不会与上一轮末项重复。
 *
 * @param count - 总项数（>= 2）
 * @param initialIndex - 初始已使用的索引
 * @returns 每次调用返回下一个不重复随机索引的函数
 * @example const nextIdx = createShuffleBag(10, 0);
 * @stability internal
 */
export function createShuffleBag(count: number, initialIndex: number): () => number {
  let bag: number[] = [];
  let last = initialIndex;

  const refill = (): void => {
    bag = Array.from({ length: count }, (_, idx) => idx).filter((idx) => idx !== last);
    for (let i = bag.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      const tmp = bag[i]!;
      bag[i] = bag[j]!;
      bag[j] = tmp;
    }
  };

  refill();

  return (): number => {
    if (bag.length === 0) {
      refill();
    }
    const picked = bag.pop()!;
    last = picked;
    return picked;
  };
}
