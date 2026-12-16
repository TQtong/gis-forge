import { describe, expect, it, vi } from 'vitest';
import { constrainCameraToTerrain, createCamera25D } from '../../src/packages/camera-25d/src/index.ts';
import { computeRasterCoveringTiles } from '../../src/packages/layer-tile-raster/src/RasterTileLayer.ts';
import { TerrainEdges } from '../../src/packages/layer-tile-raster/src/terrain-edge-profiles.ts';
import { surfaceTile, terrainLoading, terrainViewport } from '../fixtures/terrain-loading.ts';

// 在边界两侧分别命中不同块。即使地形在一个细格内升降数千米，取样位置差也小于厘米级容差。
const EPSILON = 1e-8;
const MAX_GAP_METRES = 0.01;
const GRID = 64;
const FACE_INDEX_COUNT = GRID * GRID * 2 * 3;
const row = Array.from({ length: 7 }, (_, i) => surfaceTile(10, 300 + i, 512));

/**
 * 对七块横向相邻瓦片的所有共边检查顶点和两顶点间的连续性。
 * @param height 对最近绘制帧采样的公开查询封装。
 * @returns 边界两侧最大的高度差，单位米。
 * @example const gap = rowGap(f.height)
 */
function rowGap(height: ReturnType<typeof terrainLoading>['height']): number {
  let largest = 0;
  for (let x = 301; x <= 306; x++) {
    for (const t of [1 / GRID, 0.25, 0.5, 43.5 / GRID, 63 / GRID]) {
      const west = height(10, x - EPSILON, 512 + t);
      const east = height(10, x + EPSILON, 512 + t);
      largest = Math.max(largest, Math.abs(west - east));
    }
  }
  return largest;
}

describe('2.5D 地形加载时的相邻网格', () => {
  it('四块交点仅一块待采样时，内侧不产生超出恒高源的尖峰', () => {
    const f = terrainLoading(() => 1200);
    const area = [...row.slice(0, 2), surfaceTile(10, 300, 513), ...row.slice(3, 6), surfaceTile(10, 301, 513)];
    for (const time of [0, 16, 141, 266]) {
      f.frame(time, area);
      for (let y = -16; y <= 16; y++) {
        let previous = f.height(10, 301 - 17 / GRID, 513 + y / GRID);
        for (let x = -16; x <= 16; x++) {
          const h = f.height(10, 301 + x / GRID, 513 + y / GRID);
          expect(h).toBeGreaterThanOrEqual(-0.001);
          expect(h).toBeLessThanOrEqual(1200.001);
          expect(Math.abs(h - previous)).toBeLessThan(100);
          previous = h;
        }
      }
    }
  });

  it('z20 首批 DEM 到达时，排队区与空网格从同一相机目标面接续', () => {
    const camera = { ...createCamera25D({ center: [0, 0], zoom: 20, pitch: 1.36 }).update(0, terrainViewport), targetElevation: 0 };
    let ready = false;
    const f = terrainLoading(() => ready ? 1200 : null, camera);
    const middle = 2 ** 19;
    const area = Array.from({ length: 7 }, (_, i) => surfaceTile(20, middle + i - 6, middle));
    f.frame(0, area);
    f.frame(16, area);
    ready = true;
    camera.targetElevation = 1200;
    f.source.revision++;
    for (const time of [32, 48, 160, 310]) {
      f.frame(time, area);
      for (let x = -32; x <= 32; x++) {
        expect(f.height(20, middle + x / GRID, middle + 0.5)).toBeCloseTo(1200, 3);
      }
    }
  });

  it('跨世界副本共用采样，按实际显示位置匹配相邻粗边', () => {
    const f = terrainLoading((_lng, lat) => {
      const v = (1 - Math.asinh(Math.tan(lat * Math.PI / 180)) / Math.PI) / 2;
      return 1200 + 100 * Math.sin(Math.PI * GRID * (2 * v));
    });
    const area = [surfaceTile(2, 2, 1), surfaceTile(1, 0, 0), surfaceTile(2, 5, 1)];
    f.frame(0, area);
    const y = 1 + 9 / GRID;
    expect(f.height(2, 2 + EPSILON, y)).toBeCloseTo(1200, 2);
    expect(f.height(2, 2 - EPSILON, y)).toBeCloseTo(1200, 2);
    expect(f.height(2, 6 - EPSILON, y)).toBeCloseTo(1300, 2);
  });

  it.each([1200, -100])('七块 %i 米地形跨帧建立时，共边在等待和过渡期间始终相接', elevation => {
    const f = terrainLoading(() => elevation);
    const gaps = [0, 16, 141, 266].map(time => {
      f.frame(time, row);
      return rowGap(f.height);
    });
    expect(Math.max(...gaps), `各帧高差 ${gaps.join(', ')} 米`).toBeLessThan(MAX_GAP_METRES);
    expect(f.height(10, 306.5, 512.5)).toBeCloseTo(elevation);
  });

  it('相邻图块只提交地表网格，不再把深裙边和竖墙一并画入场景', () => {
    const f = terrainLoading(() => 1200);
    for (const time of [0, 16, 141, 266]) {
      const counts = f.frame(time, row);
      expect(counts).toHaveLength(row.length);
      expect(Math.min(...counts)).toBeGreaterThan(0);
      expect(Math.max(...counts)).toBeLessThanOrEqual(FACE_INDEX_COUNT);
    }
  });

  it('新一批高程在上一轮过渡中再次变化时，批次之间也不会暴露高差', () => {
    let metres = 1200;
    const f = terrainLoading(() => metres);
    for (const time of [0, 16, 266]) f.frame(time, row);
    const gaps: number[] = [];
    for (const [start, elevation] of [[300, 2400], [425, -100]]) {
      metres = elevation;
      f.source.revision++;
      for (const offset of [0, 16, 64, 100]) {
        f.frame(start + offset, row);
        gaps.push(rowGap(f.height));
      }
    }
    // 暂停帧时只推进时钟，公开查询必须沿用已画出的过渡进度。
    const previous = f.height(10, 306.5, 512.5);
    vi.mocked(performance.now).mockReturnValue(900);
    expect(f.height(10, 306.5, 512.5)).toBe(previous);
    f.frame(900, row);
    expect(f.height(10, 306.5, 512.5)).toBeCloseTo(-100);
    expect(Math.max(...gaps)).toBeLessThan(MAX_GAP_METRES);
  });

  it.each([301, 0, 1024])('粗细瓦片在连续列 %i 的共享边按粗格分段，跨世界查询一致', edge => {
    // 每个粗格两端均为 1200，半格处相差 ±100 米。独立采样会造成典型 T 型裂缝。
    const f = terrainLoading((_lng, lat) => {
      const mercatorY = (1 - Math.asinh(Math.tan(lat * Math.PI / 180)) / Math.PI) / 2;
      return 1200 + 100 * Math.sin(Math.PI * GRID * (mercatorY * 1024 - 512));
    });
    const tiles = [
      surfaceTile(10, edge - 1, 512),
      surfaceTile(11, edge * 2, 1024), surfaceTile(11, edge * 2, 1025),
    ];
    expect(f.frame(0, tiles)).toEqual(tiles.map(() => FACE_INDEX_COUNT));
    for (const i of [0, 3, 31, 32, 48, 63]) {
      const y = 512 + (i + 0.5) / GRID;
      const coarse = f.height(10, edge - EPSILON, y);
      const fine = f.height(10, edge + EPSILON, y);
      expect(Math.abs(coarse - fine)).toBeLessThan(MAX_GAP_METRES);
      expect(fine).toBeCloseTo(1200, 2);
      expect(f.height(10, edge - 1024 + EPSILON, y)).toBeCloseTo(fine, 3);
    }
    // 只有共边受约束，细级内部的高频起伏应保留。
    expect(f.height(10, edge + 0.25, 512 + 0.5 / GRID)).toBeCloseTo(1300, 2);
  });

  it.each([1, 2, 4, 6])('相差 %i 级时，所有角点周围的三角形覆盖守恒且拾取落在绘制面上', difference => {
    const side = GRID + 1, stride = 2 ** difference;
    const edges = new TerrainEdges(3);
    // 避免线性斜面恰好让未归并的三角形也取得相同高度。
    const heights = Float32Array.from({ length: side ** 2 }, (_, i) => 600 + 200 * Math.sin(i));
    const mesh = { heights, previousHeights: heights, drawnProgress: 1 };
    for (const east of [false, true]) for (const south of [false, true]) {
      const x = east ? 127 : 128, y = south ? 127 : 128;
      const z = 8 - difference;
      const col = Math.floor(x / stride), row = Math.floor(y / stride);
      const key = `8/${x}/${y}`;
      edges.add(key, { x, y, z: 8 }, mesh, 1, 0);
      edges.add('vertical', { x: col + (east ? 1 : -1), y: row, z }, mesh, 1, 0);
      edges.add('horizontal', { x: col, y: row + (south ? 1 : -1), z }, mesh, 1, 0);
      edges.solve();
      const patch = edges.visible.get(key)!;
      expect(patch.stitched).toBe(true);
      let area = 0, error = 0, collapsed = 0;
      for (let j = 0; j < GRID; j++) for (let i = 0; i < GRID; i++) {
        const a = j * side + i, b = a + 1, c = a + side, d = c + 1;
        for (const tri of [[a, c, b], [b, c, d]]) {
          const [p, q, r] = tri.map(index => patch.vertexIndex(index));
          if (p === q || q === r || p === r) { collapsed++; continue; }
          const px = p % side, qx = q % side, rx = r % side;
          const py = Math.floor(p / side), qy = Math.floor(q / side), ry = Math.floor(r / side);
          const twice = (qy - py) * (rx - px) - (qx - px) * (ry - py);
          // 三个不同端点绝不允许共线或翻面，否则会再次形成竖直面或重叠面。
          if (twice <= 0) { expect(twice).toBeGreaterThan(0); }
          area += twice / 2;
          const centroid = patch.sample((px + qx + rx) / 3, (py + qy + ry) / 3);
          const expected = (patch.height(p) + patch.height(q) + patch.height(r)) / 3;
          error = Math.max(error, Math.abs(centroid - expected));
        }
      }
      expect(collapsed).toBe(2 * (GRID - GRID / stride));
      expect(area).toBe(GRID ** 2);
      expect(error).toBeLessThan(1e-6);
    }
  });

  it('南北混合层级的 T 形接点在细块分批到达期间保持三方相接', () => {
    const f = terrainLoading(lng => 1200 + 100 * Math.sin(Math.PI * GRID * ((lng + 180) / 360 * 1024 - 300)));
    // 第一块覆盖北侧，南侧一对细块排在第六、七位，分别在两帧中采样。
    const tiles = [
      surfaceTile(10, 300, 511), ...[302, 303, 304, 305].map(x => surfaceTile(10, x, 511)),
      surfaceTile(11, 600, 1024), surfaceTile(11, 601, 1024),
    ];
    for (const time of [0, 16, 141, 266]) {
      f.frame(time, tiles);
      const junction = [-EPSILON, EPSILON].flatMap(dx => [-EPSILON, EPSILON]
        .map(dy => f.height(10, 300.5 + dx, 512 + dy)));
      expect(Math.max(...junction) - Math.min(...junction)).toBeLessThan(MAX_GAP_METRES);
      for (const x of [300 + 3.5 / GRID, 300 + 48.5 / GRID]) {
        const south = f.height(10, x, 512 + EPSILON);
        const north = f.height(10, x, 512 - EPSILON);
        expect(Math.abs(north - south)).toBeLessThan(MAX_GAP_METRES);
      }
    }
  });

  it('北京 z14、75° 俯仰，北侧先就绪时前景接入不会产生整排千米竖墙', () => {
    const base = createCamera25D({ center: [116.3974, 39.9093], zoom: 14, pitch: 75 * Math.PI / 180 })
      .update(0, terrainViewport);
    const camera = constrainCameraToTerrain(base, terrainViewport, () => 1200);
    const f = terrainLoading(() => 1200, camera);
    const all = computeRasterCoveringTiles(camera, terrainViewport.width, terrainViewport.height, 1, 25)
      .map(c => surfaceTile(c.z, c.x, c.y));
    const centerY = (1 - Math.asinh(Math.tan(camera.center[1] * Math.PI / 180)) / Math.PI) / 2;
    const north = all.filter(({ targetCoord: c }) => (c.y + 0.5) / 2 ** c.z < centerY);
    expect(all.length - north.length).toBeGreaterThan(6);
    // 先使北侧几何收敛，再一次加入其余影像，重现前景多个网格排队的时序。
    for (let frame = 0; frame < 34; frame++) f.frame(16 * frame, north);
    f.frame(800, north);
    expect(f.surface.needsRedraw).toBe(false);
    for (let offset = 0; offset <= 416; offset += 16) {
      f.frame(816 + offset, all);
      for (const x of [13488.5, 13489.5, 13490.5]) {
        const a = f.height(14, x, 6208 - EPSILON);
        const b = f.height(14, x, 6208 + EPSILON);
        expect(Math.abs(a - b), `列 ${x}，接入后 ${offset} ms`).toBeLessThan(MAX_GAP_METRES);
      }
    }
    expect(f.height(14, 13489.5, 6208.5)).toBeCloseTo(1200);
    expect(f.surface.needsRedraw).toBe(false);
  });
});
