/**
 * 虚构江湾港区域。局部坐标以千米表示，沿用海港的原点和 12° 城市轴。
 * 中景全由经纬度地物组成，数据可与街区同时存在并独立查询。
 */
import type { Feature, Position } from '../packages/core/src/types/index.ts';
import { WGS84_A, WGS84_E2 } from '../packages/core/src/geo/ellipsoid.ts';

/** 东西、南北方向的千米数。 */
type Point = [number, number];
type Region = Record<'land' | 'routes' | 'places', Feature[]>;
const RAD = Math.PI / 180;
const ANGLE = RAD * 12, LAT = RAD * 31.24;
const D = 1 - WGS84_E2 * Math.sin(LAT) ** 2;
/** 局部一千米在原点处对应的经度和纬度差。 */
const LON_STEP = 1000 * Math.sqrt(D) / (RAD * WGS84_A * Math.cos(LAT));
const LAT_STEP = 1000 * D ** 1.5 / (RAD * WGS84_A * (1 - WGS84_E2));
/** 内河、陆地交通与临海节点使用独立色系。 */
const RIVER = '#09829b', LOWLAND = '#285650', CITY = '#304f5c', ARTERY = '#a5bbb0';

/**
 * 将设计坐标写入与近景同源的地理位置。区域最高点低于近景地块。
 * @param point 以澜塔为中心的局部坐标。
 * @param height 椭球高，米。
 * @returns GeoJSON 三维位置。
 * @example position([0, 0], 0)
 */
function position([x, y]: Point, height: number): Position {
  return [121.495 + LON_STEP * (x * Math.cos(ANGLE) + y * Math.sin(ANGLE)),
    31.24 + LAT_STEP * (y * Math.cos(ANGLE) - x * Math.sin(ANGLE)), height];
}

/**
 * 用通过每个节点的 Catmull–Rom 曲线连接道路及水系，端点不外插。
 * @param nodes 所有控制点。
 * @param steps 每段的采样数。
 * @returns 采样后的路径。
 * @example smooth([[0, 0], [5, 3], [12, 4]])
 */
function smooth(nodes: Point[], steps = 6): Point[] {
  const path: Point[] = [];
  for (let i = 0; i < nodes.length - 1; i++) {
    const a = nodes[Math.max(0, i - 1)], b = nodes[i], c = nodes[i + 1], d = nodes[Math.min(nodes.length - 1, i + 2)];
    for (let j = 0; j < steps; j++) {
      const t = j / steps, p: Point = [0, 0];
      for (let k = 0; k < 2; k++) {
        const left = (c[k] - a[k]) / 2, right = (d[k] - b[k]) / 2;
        p[k] = b[k] + t * ((1 - t) ** 2 * left - (1 - t) * t * right + t * (3 - 2 * t) * (c[k] - b[k]));
      }
      path.push(p);
    }
  }
  path.push(nodes[nodes.length - 1]);
  return path;
}

/**
 * 使用多个频率生成不规则群岛、湿地和丘陵轮廓，各级轮廓保持同一地形脉络。
 * @param x 中心横坐标。
 * @param y 中心纵坐标。
 * @param rx 主轴半径。
 * @param ry 次轴半径。
 * @param angle 旋转角，度。
 * @param jagged 粗糙度。
 * @param count 采样数。
 * @returns 未重复首点的闭合轮廓。
 * @example outline(42, 18, 8, 3, 25)
 */
function outline(x: number, y: number, rx: number, ry: number, angle: number, jagged = 1, count = 28): Point[] {
  const phase = x * 0.47 + y * 0.29;
  const cos = Math.cos(angle * RAD), sin = Math.sin(angle * RAD);
  return Array.from({ length: count }, (_, i): Point => {
    const a = i / count * 2 * Math.PI;
    const r = 1 + jagged * (0.14 * Math.cos(3 * a + phase) + 0.09 * Math.sin(6 * a - phase) + 0.05 * Math.cos(11 * a));
    const u = Math.cos(a) * rx * r, v = Math.sin(a) * ry * r;
    return [x + u * cos - v * sin, y + u * sin + v * cos];
  });
}

/**
 * 由多处岬角和港湾构成的海岸线。近海等深带与陆地边界共享节点。
 * @param y 局部纬向距离。
 * @returns 海岸横坐标，千米。
 * @example coast(0)
 */
function coast(y: number): number {
  return 31 + 11 * Math.sin(y / 17) - 6 * Math.sin(y / 5.3) + 2.7 * Math.cos(y / 2.8)
    + 1.1 * Math.sin(y * 1.63) + 12 * Math.sin(y / 44);
}

/**
 * 按空间范围分层构图，区域颜色先于街道与位置标记写入。
 * @returns 七层港区近景之下的三类区域数据。
 * @example createRegion().places.length
 */
function createRegion(): Region {
  const land: Feature[] = [], routes: Feature[] = [], places: Feature[] = [];

  /**
   * 同一地物的多个轮廓合并为一个 MultiPolygon，降低跨线程对象数量。
   * @param name 名称。
   * @param color 地表颜色。
   * @param shapes 环集合。
   * @param z 椭球高，米。
   * @returns 无。
   * @example area('湿地', LOWLAND, [outline(12, 34, 8, 3, 10)], 0.5)
   */
  function area(name: string, color: string, shapes: Point[][], z: number): void {
    const coordinates = shapes.map(ring => {
      const closed = ring.map(p => position(p, z));
      closed.push(closed[0]);
      return [closed];
    });
    land.push({ type: 'Feature', id: 'land-' + land.length, properties: { name, color },
      geometry: { type: 'MultiPolygon', coordinates } });
  }

  /**
   * 批量发出同一等级道路。实际线宽按地图比例尺投影。
   * @param name 路名。
   * @param color 线色。
   * @param width 以米表示的制图宽度。
   * @param paths 路段集合。
   * @param z 椭球高，米。
   * @returns 无。
   * @example line('内环', ARTERY, 100, [ring])
   */
  function line(name: string, color: string, width: number, paths: Point[][], z = 1.1): void {
    routes.push({ type: 'Feature', id: 'link-' + routes.length, properties: { name, color, width },
      geometry: { type: 'MultiLineString', coordinates: paths.map(path => path.map(p => position(p, z))) } });
  }

  /**
   * 平行河岸间按段铺面，控制曲面上单个三角形的跨度。
   * @param name 水域名。
   * @param path 原始轴线。
   * @param start 起始宽度，千米。
   * @param end 终止宽度，千米。
   * @param color 水色。
   * @returns 无。
   * @example channel('河口', [[1, 2], [6, 5]], 0.5, 3)
   */
  function channel(name: string, path: Point[], start: number, end: number, color = RIVER): void {
    const trace = smooth(path, 9);
    const strips: Point[][] = [];
    let lower: Point | undefined, upper: Point | undefined;
    for (let i = 0; i < trace.length; i++) {
      const a = trace[Math.max(0, i - 1)], b = trace[Math.min(trace.length - 1, i + 1)];
      const t = i / (trace.length - 1), dx = b[0] - a[0], dy = b[1] - a[1];
      const r = (start + (end - start) * t ** 1.4) / (2 * Math.hypot(dx, dy));
      const [x, y] = trace[i];
      const lo: Point = [x + dy * r, y - dx * r], hi: Point = [x - dy * r, y + dx * r];
      if (lower && upper) strips.push([lower, lo, hi, upper]);
      lower = lo; upper = hi;
    }
    area(name, color, strips, 0.93);
  }

  // 以海岸为共同边界向两侧延伸，浅水带宽随海湾收缩，外侧海域渐变至自然深水色。
  const bands: [number, string][] = [
    [-320, LOWLAND], [-225, LOWLAND], [-155, LOWLAND], [-95, LOWLAND], [-46, LOWLAND],
    [-12, LOWLAND], [0, '#128b99'], [2, '#0e8295'], [7, '#0c798e'], [18, '#0f7089'],
    [38, '#116987'], [72, '#126384'], [120, '#145d7b'], [170, '#175b78'], [230, '#195876'], [320, '#195876'],
  ];
  for (let i = 0; i < bands.length - 1; i++) {
    const [start, color] = bands[i], end = bands[i + 1][0];
    const strips: Point[][] = [];
    for (let y = -216; y < 216; y += 2) {
      const a = coast(y), b = coast(y + 2);
      // 衰减长度大于岸线最大振幅，确保等深带向远海平滑时不会反转或相交。
      const x = (d: number, c: number): number => d + 31 + (c - 31) / (1 + Math.abs(d) / 68);
      strips.push([[x(start, a), y], [x(end, a), y], [x(end, b), y + 2], [x(start, b), y + 2]]);
    }
    area(i < 6 ? '河谷平原' : '东湾海域', color, strips, 0);
  }

  // 西侧丘陵以层叠的狭长脊线形成南北两道分水岭，之间留给下游城镇。
  const hills = [[-113, 72, 65, 41, 16], [-69, 53, 39, 19, 28], [-95, -63, 71, 36, -31],
    [-62, -47, 25, 16, -35], [-36, -73, 43, 29, 23], [-144, -8, 41, 52, -14], [-15, 88, 55, 27, 16],
    [0, -120, 36, 58, -20], [-8, -52, 14, 7, 35], [-82, 10, 17, 9, 12]];
  for (const [i, color] of ['#285f54', '#296858', '#2b715c', '#30795f', '#3a8263'].entries()) {
    const s = 1 - i * 0.155;
    area('青岚山脉', color, hills.map(([x, y, w, h, a]) => outline(x, y, w * s, h * s, a, 1, 48)), 0.12 + i * 0.06);
  }

  // 近岸群岛与潟湖。轮廓收缩后露出明亮的浅滩边带。
  const islands = [[65, 49, 17, 3.2, 33], [84, 55, 5, 2, 28], [54, 9, 7, 1.8, 8], [58, 5, 4, 1, 10],
    [48, -17, 9, 3.4, 17], [40, -27, 3.5, 1.4, 12], [71, -41, 21, 7, 48], [83, -35, 5, 2, 48],
    [88, -23, 4.5, 1.6, 58], [55, -57, 9, 6, 20], [109, 18, 11, 4, -20], [99, 29, 7, 1.7, -23],
    [42, 83, 23, 5, 31], [93, -64, 11, 4, 67], [23, -59, 9, 4, 26]];
  for (const [i, color] of ['#128293', '#1f979f', '#4a9881', '#367a62', '#2b6755'].entries()) {
    const s = [1.46, 1.2, 1, 0.9, 0.67][i];
    area('星沙群岛', color, islands.map(([x, y, w, h, a]) => outline(x, y, w * s, h * s, a)), 0.45 + i * 0.04);
  }
  for (const [x, y, w, h] of [[-55, -18, 14, 8], [-29, 9, 6, 3], [-81, 55, 11, 5], [-18, -42, 6, 4]]) {
    area('湖滨湿地', '#337964', [outline(x, y, w * 1.3, h * 1.4, -21)], 0.4);
    area('澄湖', '#0e8093', [outline(x, y, w, h, -21)], 0.52);
  }

  // 区域交通节点。各中心具有不同的密度、轴向与核心区范围。
  const centres: [string, number, number, number, number][] = [
    ['江湾港', 0, 0, 19, 0], ['临川', -36, 20, 6.5, 18], ['西洲', -79, 3, 9, -20],
    ['青岚', -96, 32, 7.2, 25], ['澄湖', -44, -29, 7, 12], ['南桥', -8, -31, 7.5, -28],
    ['柳堤', -22, 52, 8, 31], ['云港', 15, 52, 11, -14], ['临海', 11, -62, 6, -8],
    ['北浦', 8, 21, 6.5, 27], ['镜湾', 23, -4, 5, 12], ['繁星岛', 71, -41, 4.2, 48],
    ['滨西', -28, -4, 5, -22], ['松谷', -75, -40, 5, 28], ['石岚', -56, 33, 6, -10],
  ];
  for (const [index, [name, x, y, size, angle]] of centres.entries()) {
    for (const [j, color] of ['#325f5e', '#375761', CITY].entries()) {
      const scale = size * (1.25 - 0.2 * j);
      area(name + '城区', color, [outline(x, y, scale, scale * 0.79, angle, 0.72, 34)], 0.54 + 0.04 * j);
    }
    const cos = Math.cos(angle * RAD), sin = Math.sin(angle * RAD);
    const point = (u: number, v: number): Point => [x + u * cos - v * sin, y + v * cos + u * sin];
    const n = index === 0 ? 11 : 4, step = size / n;
    const streets: Point[][] = [], blocks: Point[][] = [], green: Point[][] = [];
    for (let i = -n; i <= n; i++) {
      const reach = Math.sqrt(n * n - i * i);
      if (reach === 0) continue;
      streets.push([point(i * step, -reach * step * 0.78), point(i * step, reach * step * 0.78)]);
      streets.push([point(-reach * step, i * step * 0.78), point(reach * step, i * step * 0.78)]);
      for (let j = -n; j < n; j++) {
        if (Math.hypot(i + 0.5, j + 0.5) > n - 0.3) continue;
        const a = (i + 0.07) * step, b = (j + 0.07) * step * 0.78;
        const w = step * 0.86, h = w * 0.78;
        const plot = [point(a, b), point(a + w, b), point(a + w, b + h), point(a, b + h)];
        if ((7 * i + 3 * j + index) % 9 === 1) green.push(plot);
        else blocks.push(plot);
      }
    }
    area(name + '组团', '#44626b', blocks, 0.71);
    area(name + '绿地', '#398163', green, 0.72);
    line(name + '街网', '#617f85', index === 0 ? 49 : 95, streets, 0.77);
    const loop = outline(x, y, size, size * 0.8, angle, 0.19, 36);
    line(name + '环路', '#89a9a9', index === 0 ? 135 : 120, [loop.concat([loop[0]])]);
    if (index > 0) places.push({ type: 'Feature', id: 'place-' + index,
      properties: { name, color: index % 3 ? '#ede0b2' : '#ffaf62', radius: size >= 7 ? 4.4 : 3.3 },
      geometry: { type: 'Point', coordinates: position([x, y], 1.45) } });
  }

  // 弯曲的三角洲主汊与支流在城区外围分汇。近景河段接续港区相同岸线。
  channel('澜江', [[-205, 17], [-146, 31], [-113, 20], [-94, 12], [-70, 15], [-46, 25], [-30, 29],
    [-12, 23], [4, 30], [19, 35], [32, 33], [43, 26], [54, 24], [75, 26]], 2.6, 13);
  channel('北分汊', [[-43, 26], [-22, 37], [0, 38], [19, 35], [37, 40], [58, 39]], 1.4, 6);
  channel('西溪', [[-116, -51], [-89, -21], [-72, -21], [-56, -18], [-42, -13], [-35, -7], [-21, -10],
    [-13, -3], [-8, -2], [-3.24, -0.28]], 1.4, 0.32);
  channel('南渠', [[-56, -18], [-40, -24], [-27, -22], [-18, -29], [-5, -24], [8, -30], [22, -36]], 0.72, 3.4);
  channel('东洲口', [[3.24, -0.3], [7, 0.1], [12, 3], [17, 1.8], [22, 3], [27, 2], [33, 0.4], [44, 1.3]], 0.32, 3.3);
  channel('芦湾', [[-82, 14], [-72, 4], [-64, -10], [-56, -18]], 0.8, 1.3);
  channel('环港河', [[-12, 24], [-7, 12], [-10, 5], [-8, -2]], 1.15, 0.54);
  channel('东汊', [[4, 30], [15, 20], [18, 12], [22, 3]], 1.7, 0.75);
  const creek: Point[][] = [];
  let last: Point[] = [];
  for (let i = -27; i <= 27; i++) {
    const x = i * 0.12;
    const y = -0.163 + 0.083 * Math.sin(x / 0.34) + 0.036 * Math.cos(x / 0.197);
    const pair: Point[] = [[x, y - 0.262 - 0.04 * Math.cos(x / 0.59)], [x, y]];
    if (last.length) creek.push([last[0], pair[0], pair[1], last[1]]);
    last = pair;
  }
  area('江湾航道', RIVER, creek, 0.94);
  area('芦苇洲', '#41806a', [outline(29, 34, 7, 1.55, -8), outline(42, 27, 6, 1.4, -18),
    outline(-15, 24, 4.5, 0.95, -9), outline(53, 23, 3.7, 1.1, 6)], 0.99);

  // 分级交通线先写深色路肩，再写中心通道；主城内部保留较细的城市道路。
  const express: Point[][] = [
    [[-168, -15], [-124, -7], [-79, 3], [-56, 1], [-28, -4], [-20, -1], [-12, 1], [-5, 2]],
    [[-119, 85], [-96, 32], [-79, 3], [-76, -20], [-75, -40], [-94, -77]],
    [[-96, 32], [-71, 26], [-56, 33], [-36, 20], [-23, 14], [-12, 11], [-4, 5]],
    [[-56, 33], [-22, 52], [-5, 54], [15, 52], [24, 68], [12, 107]],
    [[-28, -4], [-33, 8], [-36, 20], [-22, 52], [-29, 109]],
    [[-75, -40], [-44, -29], [-32, -14], [-28, -4]],
    [[-44, -29], [-28, -26], [-8, -31], [4, -28], [10, -14], [23, -4]],
    [[-6, -5], [-19, -14], [-23, -23], [-44, -29]],
    [[-4, -6], [-9, -17], [-8, -31], [4, -46], [11, -62], [-4, -96]],
    [[6, -3], [15, -5], [23, -4], [24, 6], [21, 18], [8, 21], [7, 10], [4, 5]],
    [[8, 21], [5, 31], [12, 41], [15, 52]],
  ];
  const links = express.map(path => smooth(path));
  line('区域快速路路肩', '#243e4a', 535, links, 1.11);
  line('区域快速路', ARTERY, 245, links, 1.18);
  const belt = outline(0, 0, 7.2, 5.6, 0, 0.22, 40);
  line('江湾内环', '#d7c49c', 109, [belt.concat([belt[0]])], 1.21);
  line('港区联络线', '#b3cac1', 64, [
    [[-6.8, 1.94], [-4.3, 1.94], [-2.9, 1.875]], [[3, -1.125], [5, -1.16], [6.9, -1.25]],
    [[-4, -4.5], [-2.61, -3], [-2.61, 3], [-2.9, 5]], [[2.61, -5], [2.61, 5.2]],
  ], 1.24);
  return { land, routes, places };
}

/** 可独立开关的离线区域源，按地表、交通、节点顺序绘制。 */
export const regionData: Region = /* @__PURE__ */ createRegion();
