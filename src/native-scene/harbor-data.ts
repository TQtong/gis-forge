/**
 * 原创虚构的滨江街区。经纬度仅用作空间锚点，建筑、道路和水岸均为设计数据。
 * 七个 GeoJSON 源由同一套局部米制坐标生成，不依赖网络或渲染模式。
 */
import type { Feature, Position } from '../packages/core/src/types/index.ts';
import { WGS84_A, WGS84_E2 } from '../packages/core/src/geo/ellipsoid.ts';

/** 地标与场景的共同原点，度。 */
const ORIGIN = [121.495, 31.24] as const;
/** 局部地图轴相对正北顺时针旋转 12°。 */
const ROTATION = 12 * Math.PI / 180;
const LAT = ORIGIN[1] * Math.PI / 180;
const D = 1 - WGS84_E2 * Math.sin(LAT) ** 2;
/** 从局部米数到度的换算使用原点处卯酉圈、子午圈曲率半径。 */
const EAST = 180 * Math.sqrt(D) / (Math.PI * WGS84_A * Math.cos(LAT));
const NORTH = 180 * D ** 1.5 / (Math.PI * WGS84_A * (1 - WGS84_E2));
/** 街区中心距离，米。 */
const BLOCK_X = 180, BLOCK_Y = 150;
/** 为斜视远景增加外圈，内部 2.8 公里为主要可选街区。 */
const RANGE = 3240;
/** 街区内的水平坐标与可选高程，单位米。 */
type Local = [number, number, number?];
/** 桥梁顶点必须显式指定三维坐标，单位米。 */
type Node3D = [number, number, number];

/**
 * 生成同一经纬度锚定的地物，z 为椭球高。
 * @param p 局部米制位置。
 * @param height 没有显式 Z 值时的高度。
 * @returns GeoJSON 坐标。
 * @example position([0, 0], 274)
 */
function position(p: Local, height: number): Position {
  const x = p[0] * Math.cos(ROTATION) + p[1] * Math.sin(ROTATION);
  const y = p[1] * Math.cos(ROTATION) - p[0] * Math.sin(ROTATION);
  return [ORIGIN[0] + x * EAST, ORIGIN[1] + y * NORTH, p[2] ?? height];
}

/**
 * 生成切角地块或建筑轮廓，顺序为逆时针。
 * @param x 中心横坐标。
 * @param y 中心纵坐标。
 * @param width 宽。
 * @param depth 深。
 * @param bevel 切角长度。
 * @returns 不带重复闭合点的轮廓。
 * @example block(0, 0, 62, 55, 8)
 */
function block(x: number, y: number, width: number, depth: number, bevel = 0): Local[] {
  const l = x - width / 2, r = x + width / 2, b = y - depth / 2, t = y + depth / 2;
  const c = Math.min(bevel, width / 2, depth / 2);
  return c > 0
    ? [[l + c, b], [r - c, b], [r, b + c], [r, t - c], [r - c, t], [l + c, t], [l, t - c], [l, b + c]]
    : [[l, b], [r, b], [r, t], [l, t]];
}

/**
 * 生成用于圆形地标、喷泉或广场的椭圆。
 * @param x 圆心横坐标。
 * @param y 圆心纵坐标。
 * @param rx 横向半径。
 * @param ry 纵向半径。
 * @param count 细分段数。
 * @returns 逆时针轮廓。
 * @example oval(0, 0, 36, 36, 12)
 */
function oval(x: number, y: number, rx: number, ry: number, count = 24): Local[] {
  return Array.from({ length: count }, (_, i): Local => {
    const angle = i * 2 * Math.PI / count;
    return [x + rx * Math.cos(angle), y + ry * Math.sin(angle)];
  });
}

/**
 * 连续的河岸函数使桥头、步道、绿带和航道共用一条基准曲线。
 * @param x 沿河坐标。
 * @param side 北岸为 1，南岸为 -1。
 * @returns 河岸局部纵坐标。
 * @example shore(420, -1)
 */
function shore(x: number, side: number): number {
  const top = -163 + 83 * Math.sin(x / 340) + 36 * Math.cos(x / 197);
  return side > 0 ? top : top - 262 - 40 * Math.cos(x / 590);
}

/**
 * 构造平行岸线的带状路径，每 30 米采样一次。
 * @param side 所属岸线。
 * @param offset 正值沿陆地方向。
 * @param x0 西边界。
 * @param x1 东边界。
 * @returns 路径采样点。
 * @example quay(1, 12, -240, 240)
 */
function quay(side: number, offset: number, x0 = -RANGE, x1 = RANGE): Local[] {
  const result: Local[] = [];
  for (let x = x0; x < x1; x += 30) result.push([x, shore(x, side) + side * offset]);
  result.push([x1, shore(x1, side) + side * offset]);
  return result;
}

/**
 * 从道路轴线、河岸和桥跨生成带真实截面的斜拉桥。各材质分开聚合，
 * 避免每条索、每片钢梁都占用独立拾取编号。各三角面保留自身高程。
 * @param output 全场景的桥梁网格源。
 * @param x 道路横坐标，米。
 * @param name 桥名。
 * @returns 无。
 * @example bridge(mesh, 450, '星湾大桥')
 */
function bridge(output: Feature[], x: number, name: string): void {
  const start = shore(x, -1), end = shore(x, 1), span = end - start;
  const main = Math.abs(x) === 450;
  const summit = main ? 107 : 78;
  // 材质顺序也决定正交压平时的覆盖顺序，先梁底、再路面和索塔。
  const materials = {
    steel: ['箱梁', '#486474'], edge: ['桥缘', '#e8e3d9'], road: ['行车道', '#647f8b'],
    line: ['中央分隔带', '#f7d39b'], dark: ['桥塔侧面', '#91afbc'], stone: ['索塔', '#fff4dc'],
    tie: ['斜拉索', '#eff8f6'], crown: ['塔顶横梁', main ? '#ff9959' : '#f6ddab'],
  } as const;
  type Material = keyof typeof materials;
  const groups: Record<Material, Position[][][]> = {
    steel: [], edge: [], road: [], line: [], dark: [], stone: [], tie: [], crown: [],
  };

  /**
   * 沿同一条对角线把四边形拆成两片闭合三角形，垂直面同样保留。
   * @param part 材质分组。
   * @param a 第一个顶点。
   * @param b 第二个顶点。
   * @param c 第三个顶点。
   * @param d 第四个顶点。
   * @returns 无。
   * @example quad('road', a, b, c, d)
   */
  function quad(part: Material, a: Node3D, b: Node3D, c: Node3D, d: Node3D): void {
    const p = position(a, a[2]), q = position(b, b[2]), r = position(c, c[2]), s = position(d, d[2]);
    groups[part].push([[p, q, r, p]], [[p, r, s, p]]);
  }

  /**
   * 用两个四角截面封闭棱台，允许两截面偏移、收分和倾斜。
   * @param lower 起始截面。
   * @param upper 结束截面。
   * @param fill 受光侧颜色。
   * @param shade 背光侧颜色。
   * @returns 无。
   * @example beam(bottom, top, 'stone', 'dark')
   */
  function beam(lower: Node3D[], upper: Node3D[], fill: Material, shade = fill): void {
    quad(shade, lower[3], lower[2], lower[1], lower[0]);
    for (let i = 0; i < 4; i++) {
      const j = (i + 1) % 4;
      quad(i === 0 || i === 3 ? fill : shade, lower[i], lower[j], upper[j], upper[i]);
    }
    quad(fill, upper[0], upper[1], upper[2], upper[3]);
  }

  /**
   * 桥面在岸边平滑衔接引桥，在江心带有轻微拱度。
   * @param y 沿桥方向坐标。
   * @returns 桥面高程，米。
   * @example deck(start)
   */
  function deck(y: number): number {
    const distance = Math.max(0, start - y, y - end);
    if (distance > 0) return 18 - 13 * distance / 135;
    return 18 + 3 * Math.sin(Math.PI * (y - start) / span);
  }

  // 桥底箱梁、侧边步道与行车道共用每一道桥面断面，路面比步道低 0.2 米。
  const stations = [start - 135, start - 54, start];
  for (let i = 1; i <= 12; i++) stations.push(start + span * i / 12);
  stations.push(end + 54, end + 135);
  for (let i = 1; i < stations.length; i++) {
    const a = stations[i - 1], b = stations[i], h = deck(a), k = deck(b);
    quad('steel', [x - 12, a, h - 4], [x - 12, b, k - 4], [x + 12, b, k - 4], [x + 12, a, h - 4]);
    quad('road', [x - 11, a, h], [x + 11, a, h], [x + 11, b, k], [x - 11, b, k]);
    quad('line', [x - 1, a, h + 0.1], [x + 1, a, h + 0.1], [x + 1, b, k + 0.1], [x - 1, b, k + 0.1]);
    for (const side of [-1, 1]) {
      const outer = x + 16 * side, inner = x + 11 * side, girder = x + 12 * side;
      quad('steel', [girder, a, h - 4], [girder, b, k - 4], [outer, b, k - 1], [outer, a, h - 1]);
      quad('edge', [outer, a, h - 1], [outer, b, k - 1], [outer, b, k + 0.2], [outer, a, h + 0.2]);
      quad('edge', [inner, a, h + 0.2], [outer, a, h + 0.2], [outer, b, k + 0.2], [inner, b, k + 0.2]);
      quad('steel', [inner, a, h], [inner, b, k], [inner, b, k + 0.2], [inner, a, h + 0.2]);
    }
  }

  for (const fraction of [0.23, 0.77]) {
    const y = start + fraction * span;
    /**
     * 生成塔身的水平矩形截面，收分后保留塔门透空。
     * @param cx 截面中心横坐标。
     * @param z 截面高程。
     * @param w 截面宽度。
     * @param d 截面长度。
     * @returns 逆时针排列的四个三维顶点。
     * @example section(x, 7, 47, 16)
     */
    const section = (cx: number, z: number, w: number, d: number): Node3D[] =>
      block(cx, y, w, d).map(([u, v]) => [u, v, z]);
    beam(section(x, 2, 50, 18), section(x, 7, 47, 16), 'dark', 'steel');
    for (const side of [-1, 1]) {
      const foot = x + side * 18, peak = x + side * 7;
      beam(section(foot, 7, 10, 13), section(foot, deck(y), 8, 10), 'stone', 'dark');
      beam(section(foot, deck(y), 8, 10), section(peak, summit, 5, 6), 'stone', 'dark');

      // 拉索沿桥长方向展开为扇形，每根由垂直于轴线的闭合方形截面扫掠。
      const count = main ? 5 : 3;
      for (let j = 1; j <= count; j++) {
        for (const direction of [-1, 1]) {
          const anchor = y + direction * span * 0.22 * j / count;
          const z = summit - 6 - (count - j) * 4;
          const top = peak + side * 11 * (summit - z) / (summit - deck(y));
          const bottom = x + side * 14;
          const dx = bottom - top, dy = anchor - y, dz = deck(anchor) + 0.2 - z;
          const run = Math.hypot(dx, dy), length = Math.hypot(dx, dy, dz);
          const nx = -dy / run, ny = dx / run;
          // 第二根法向量取轴线与第一法向量的叉积，避免拉索从侧面看变成零宽度。
          const tx = -dz * ny / length, ty = dz * nx / length, tz = run / length;
          /**
           * 计算成束斜拉索的方形护套截面，边长 1.35 米。
           * @param u 中心横坐标。
           * @param v 中心纵坐标。
           * @param w 中心高程。
           * @returns 垂直于拉索轴线的四角。
           * @example cable(top, y, z)
           */
          const cable = (u: number, v: number, w: number): Node3D[] =>
            block(0, 0, 1.35, 1.35).map(([a, b]) => [u + a * nx + b * tx, v + a * ny + b * ty, w + b * tz]);
          beam(cable(top, y, z), cable(bottom, anchor, z + dz), 'tie');
        }
      }
    }
    beam(section(x, summit - 3, 20, 7), section(x, summit + 2, 20, 7), 'crown');
  }

  for (const part of Object.keys(materials) as Material[]) {
    const [label, color] = materials[part];
    output.push({ type: 'Feature', id: 'bridge-' + x + '-' + part,
      geometry: { type: 'MultiPolygon', coordinates: groups[part] },
      properties: { name: name + '·' + label, color, bridge: name, span: Math.round(span) } });
  }
}

/**
 * 构造具备稳定 ID、公开属性和真实高度单位的场景数据。
 * @returns 底图、水域、公园、路网、建筑、桥梁网格与兴趣点。
 * @example createHarbor().buildings.find(f => f.id === 'beacon')
 */
function createHarbor(): Record<string, Feature[]> {
  const ground: Feature[] = [], water: Feature[] = [], parks: Feature[] = [];
  const roads: Feature[] = [], buildings: Feature[] = [], mesh: Feature[] = [], points: Feature[] = [];
  let seed = 20261216;
  /**
   * 固定种子的活力街区布局，运行中不随机改变建筑位置。
   * @returns [0,1) 内的伪随机数。
   * @example random()
   */
  function random(): number {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  }

  /**
   * 记录地块或建筑。按 RFC 7946 补齐环，内院反向。
   * @param target 目标数据源。
   * @param id 永久要素标识。
   * @param name 地物名称。
   * @param shape 外边界。
   * @param color 屋顶或填色。
   * @param height 顶面高程。
   * @param base 基座高程。
   * @param hole 中庭。
   * @returns 无。
   * @example face(ground, 'dock', '码头', block(80, 20, 30, 60), '#789898', 3)
   */
  function face(target: Feature[], id: string, name: string, shape: Local[], color: string,
    height: number, base = 4, hole?: Local[]): void {
    const coordinates = [shape.concat([shape[0]]).map(p => position(p, height))];
    if (hole) coordinates.push(hole.concat([hole[0]]).reverse().map(p => position(p, height)));
    target.push({ type: 'Feature', id, geometry: { type: 'Polygon', coordinates },
      properties: { name, color, height, base: target === buildings ? base : 0 } });
  }

  /**
   * 保存完整线形，桥梁等允许逐点指定高程。
   * @param name 道路或航道名。
   * @param path 中心线。
   * @param color 线色。
   * @param width 实际宽度，米。
   * @param height 默认高度。
   * @returns 无。
   * @example route('沿江路', quay(1, 44), '#769396', 14)
   */
  function route(name: string, path: Local[], color: string, width: number, height = 4.5): void {
    roads.push({ type: 'Feature', id: 'route-' + roads.length, properties: { name, color, width },
      geometry: { type: 'LineString', coordinates: path.map(p => position(p, height)) } });
  }

  /**
   * 在两条边线间生成分段色带，限制椭球弦高误差。
   * @param target 源。
   * @param name 水系名称。
   * @param lower 下沿线。
   * @param upper 上沿线。
   * @param color 填色。
   * @param height 高程。
   * @returns 无。
   * @example band(water, '航道', quay(-1, 0), quay(1, 0), '#167e90', 2)
   */
  function band(target: Feature[], name: string, lower: Local[], upper: Local[], color: string, height: number): void {
    const coordinates: Position[][][] = [];
    for (let i = 1; i < lower.length; i++) {
      const ring = [lower[i - 1], lower[i], upper[i], upper[i - 1], lower[i - 1]];
      coordinates.push([ring.map(point => position(point, height))]);
    }
    target.push({ type: 'Feature', id: 'ribbon-' + name, properties: { name, color },
      geometry: { type: 'MultiPolygon', coordinates } });
  }

  // 根据双岸曲线构造主航道、近岸浅水和绿道。远景地块分片，防止球面压住地面。
  for (let x = -RANGE; x < RANGE; x += BLOCK_X * 4) {
    for (let y = -RANGE; y < RANGE; y += BLOCK_X * 4) {
      face(ground, 'bed-' + x + '-' + y, '江岸城区', block(x + 360, y + 360, 720, 720), '#193844', 1.6);
    }
  }
  band(water, '江湾航道', quay(-1, 0), quay(1, 0), '#087e98', 2);
  for (const side of [-1, 1]) {
    const prefix = side === 1 ? '北岸' : '南岸';
    const bank = quay(side, 0);
    const shallow = quay(side, -21);
    band(water, prefix + '浅滩', side > 0 ? shallow : bank, side > 0 ? bank : shallow, '#1194a4', 2.3);
    const lawn = quay(side, 52);
    band(parks, prefix + '滨江公园', side > 0 ? bank : lawn, side > 0 ? lawn : bank, '#287965', 3.5);
    route(prefix + '护岸', bank, '#96c8bb', 6, 4.8);
    route(prefix + '漫步道', quay(side, 16), '#75aa90', 4, 4.8);
    route(prefix + '大道', quay(side, 49), '#819793', 16, 5);
    route(prefix + '中分带', quay(side, 49), '#456467', 3, 5.2);
  }

  // 中轴地标为单一可选建筑；裙楼、展馆与双塔保留各自的拾取身份。
  face(buildings, 'beacon', '澜塔', block(0, 0, 61, 64, 13), '#ffad57', 274);
  face(buildings, 'beacon-west', '澜塔西翼', block(-49, 6, 29, 51, 6), '#ffd190', 92);
  face(buildings, 'beacon-east', '澜塔东翼', block(49, 6, 29, 51, 6), '#ffe4b3', 66);
  face(buildings, 'exchange', '航运交易中心', block(-180, -2, 133, 99, 9), '#fff0d3', 45, 4,
    block(-180, -2, 56, 53, 9));
  face(buildings, 'tide', '潮汐中心', oval(180, 12, 39, 32, 14), '#c2f1ee', 183);
  face(buildings, 'observatory', '江湾观景台', oval(180, 12, 27, 22, 14), '#f9f7df', 211, 183);
  face(buildings, 'sail-a', '帆影西塔', block(-373, -7, 43, 73, 8), '#c6e7fc', 181);
  face(buildings, 'sail-b', '帆影东塔', block(-318, -25, 43, 73, 8), '#e9f7fe', 138);
  face(buildings, 'sail-lobby', '帆影广场', block(-359, 47, 125, 28, 4), '#dfeadf', 24);
  face(buildings, 'theater', '水岸剧场', oval(360, 18, 60, 39, 18), '#fff5e1', 47);
  face(buildings, 'theater-roof', '剧场天窗', oval(360, 18, 39, 24, 18), '#93cfdb', 51, 47);
  face(ground, 'plaza', '潮汐广场', block(0, 0, 157, 124, 20), '#aebdb1', 3.9);
  face(parks, 'plaza-pool', '倒影池', block(0, -49, 80, 16, 5), '#53c2c9', 4.3);

  const roofs = ['#eeeadd', '#d1e0df', '#f5f2e9', '#c1d8e3', '#f9e5cd', '#b2cbd9', '#e2ecec'];
  // 城市肌理由可步行的矩形街区组成。临江保留绿道，远景降低楼密度。
  for (let i = -16; i <= 16; i++) {
    const x = i * BLOCK_X;
    for (let j = -16; j <= 18; j++) {
      const y = j * BLOCK_Y;
      const distance = Math.hypot(x, y);
      if (distance > RANGE || (j === 0 && Math.abs(i) <= 2)) continue;
      const north = Math.max(shore(x - 80, 1), shore(x, 1), shore(x + 80, 1));
      const south = Math.min(shore(x - 80, -1), shore(x, -1), shore(x + 80, -1));
      if (y < north + 122 && y > south - 122) continue;
      const id = 'block-' + i + '-' + j;
      const name = (y > north ? '北区' : '南区') + (i + 17) + '街 ' + (j + 17) + '号';
      const park = (i === -2 && j === 1) || (i === 1 && j === 1) || random() < 0.09;
      face(park ? parks : ground, id, park ? '街心花园' : name, block(x, y, 156, 124, 7),
        park ? '#377d65' : distance > 1600 ? '#274752' : '#3a5861', 3.3);
      if (park) {
        if (distance < 1650) {
          route('绿荫步道', [[x - 68, y - 47], [x - 8, y + 16], [x + 68, y + 49]], '#90b296', 5);
          face(parks, 'pond-' + id, '园中水池', oval(x + 32, y - 19, 29, 21, 10), '#2797a0', 3.9);
          // 小型树群只放在重点街区，避免为远处不可见细节生成几何。
          for (let k = 0; k < 5; k++) {
            const cx = x - 48 + random() * 37, cy = y + 12 + 29 * random();
            face(buildings, 'tree-' + id + '-' + k, '香樟林', oval(cx, cy, 10, 11, 6),
              k % 2 ? '#58a976' : '#70b27e', 10 + random() * 7);
          }
        }
        continue;
      }
      if (distance > 1900 && random() < 0.54) continue;
      const columns = distance > 1800 ? 1 : 2;
      const rows = distance > 1350 || random() < 0.31 ? 1 : 2;
      for (let col = 0; col < columns; col++) {
        for (let row = 0; row < rows; row++) {
          if (rows > 1 && random() < 0.14) continue;
          const cx = x + (columns === 1 ? 0 : col ? 36 : -36);
          const cy = y + (rows === 1 ? 0 : row ? 29 : -29);
          const w = (44 + 19 * random()) * (columns === 1 ? 1.8 : 1);
          const d = (32 + 17 * random()) * (rows === 1 ? 1.8 : 1);
          // 一侧为金融天际线，河对岸以低层仓储园区为主，给前景留出视线。
          const skyline = y > 0 ? 157 * Math.exp(-distance / 790) : 26;
          const h = Math.round(16 + random() ** 1.75 * skyline + random() * 18);
          const tower = id + '-' + col + row;
          const roof = roofs[Math.floor(random() * roofs.length)];
          face(buildings, tower, name + '·' + (row * 2 + col + 1) + '座',
            block(cx, cy, w, d, h > 83 ? 6 : 0), roof, h);
          if (h >= 70 || (distance < 840 && random() < 0.23)) {
            face(buildings, tower + '-top', name + '·屋面机房', block(cx, cy, w * 0.53, d * 0.49),
              h > 100 ? '#f6f8ed' : '#a3bfca', h + Math.round(h * 0.13), h);
          }
        }
      }
    }
  }

  // 先截断河岸处的街道，让桥面成为唯一跨水车辆通道。
  for (let i = -17; i < 17; i++) {
    const x = BLOCK_X * (i + 0.5);
    for (const side of [-1, 1]) {
      const path: Local[] = [[x, shore(x, side) + side * 49], [x, side * 3000]];
      route('南北干路', path, '#66828b', 13);
      route('车道线', path, '#99aaac', 1.8, 4.9);
    }
  }
  for (let j = -18; j < 19; j++) {
    const y = BLOCK_Y * (j + 0.5);
    let first: number | undefined;
    for (let x = -3060; x <= 3075; x += 15) {
      const land = y >= shore(x, 1) + 47 || y <= shore(x, -1) - 47;
      if (land && x <= 3060) first ??= x;
      else if (first !== undefined) {
        if (x - first > 15) {
          const path: Local[] = [[first, y], [x - 15, y]];
          route('东西干路', path, '#688691', 13);
          route('车道线', path, '#9caead', 1.8, 4.9);
        }
        first = undefined;
      }
    }
  }

  bridge(mesh, -1350, '西港桥');
  bridge(mesh, -450, '长风桥');
  bridge(mesh, 450, '星湾大桥');
  bridge(mesh, 1350, '东港桥');

  // 指状码头与小船提供可识别的空间尺度，不使用屏幕图标拼接景物。
  for (const x of [-315, -260, -205, 160, 215, 270, 325]) {
    const y = shore(x, -1);
    face(buildings, 'pier-' + x, '游艇码头', block(x, y + 32, 10, 78), '#dcb78d', 6, 2);
    for (const side of [-1, 1]) {
      for (let i = 0; i < 3; i++) {
        const ox = x + side * 12, oy = y + 10 + i * 23;
        face(buildings, 'boat-' + x + '-' + side + '-' + i, '泊位游艇',
          [[ox - 4, oy - 8], [ox + 4, oy - 8], [ox + 4, oy + 4], [ox, oy + 10], [ox - 4, oy + 4]],
          i === 1 ? '#f6d299' : '#edfaf9', 5.5, 2);
      }
    }
  }
  for (let i = 0; i < 11; i++) {
    // 让船尾与航迹离开相邻桥墩的投影范围，平面态也可识别独立船体。
    const x = -1140 + i * 219 - (i === 3 ? 65 : 0);
    const y = (shore(x, 1) + shore(x, -1)) / 2 + (i % 2 ? 32 : -32);
    const dir = i % 2 ? 1 : -1;
    face(buildings, 'ferry-' + i, '江湾渡轮', block(x, y, 49, 13, 5), '#edf7f0', 6, 2);
    face(buildings, 'ferry-deck-' + i, '渡轮甲板', block(x - 6 * dir, y, 23, 9), '#7faac5', 10, 6);
    for (const sign of [-1, 1]) {
      route('船迹', [[x - 19 * dir, y + sign * 5], [x - 64 * dir, y + sign * 15]], '#50b8bd', 2, 2.6);
    }
  }

  for (const [id, name, x, y, z] of [
    ['station', '城市客厅', -180, -2, 50],
    ['theater', '滨水剧场', 360, 18, 56],
    ['garden', '江湾公园', -360, 150, 18],
    ['marina', '游艇码头', 215, shore(215, -1) + 36, 12],
  ] as const) {
    points.push({ type: 'Feature', id: 'poi-' + id, geometry: { type: 'Point', coordinates: position([x, y], z) },
      properties: { name, color: '#ffd070', radius: 5.5 } });
  }
  return { ground, water, parks, roads, buildings, mesh, points };
}

/** 项目首页的七类要素，按绘制顺序提供。 */
export const harborData: Record<string, Feature[]> = /* @__PURE__ */ createHarbor();
