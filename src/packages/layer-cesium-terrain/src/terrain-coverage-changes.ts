import type { TileCoord } from '../../core/src/types/tile.ts';
import { wrapTileColumn } from '../../core/src/geo/perspective-tile-cover.ts';

/** 每次变更存储归一化墨卡托西、北、东、南四个边界，含邻块的接缝带。 */
const STRIDE = 4;
/** 历史深度与高程缓存的瓦片数上限一致，单个数据源固定占用 16 KiB。 */
export const TERRAIN_CACHE_LIMIT = 512;
/** EPSG:3857 北、南界对应的纬度，弧度。 */
const LAT_LIMIT = Math.atan(Math.sinh(Math.PI));

/**
 * 将地理 TMS 的归一化纵坐标投影到 XYZ 世界坐标。两极之外保守地保留边界。
 * @param t 由南向北的 TMS 坐标，可因接缝带略微越界。
 * @returns 从北向南的墨卡托纵坐标，范围 [0, 1]。
 * @example mercatorRow(0.5)
 */
function mercatorRow(t: number): number {
  const lat = Math.max(-LAT_LIMIT, Math.min(LAT_LIMIT, (t - 0.5) * Math.PI));
  return (1 - Math.asinh(Math.tan(lat)) / Math.PI) / 2;
}

/** 每个地形源独立拥有的环形变更记录。各栅格层按自己的网格版本查询，互不消费。 */
export class TerrainCoverageChanges {
  private readonly bounds = new Float64Array(STRIDE * TERRAIN_CACHE_LIMIT);
  private global = 0;
  private version = 0;

  /** 最新数据版本，跨卸载单调递增。 @stability internal */
  get revision(): number { return this.version; }

  /**
   * 卸载、夸张或可见性改变后，旧网格不再有局部复用保证。
   * @returns 所有早于新版本的网格都需重新查询。
   * @example changes.invalidateAll()
   * @stability internal
   */
  invalidateAll(): void { this.global = ++this.version; }

  /**
   * 缓存加入或淘汰一块地理高程时记录影响范围，投影只在数据变化时计算一次。
   * @param z 地理 TMS 层级，根级宽两列。
   * @param x 规范化地理列号。
   * @param y 从南向北的行号。
   * @param margin 异级过渡带占地理块边长的比例。
   * @returns 更新数据版本，覆盖过期记录。
   * @example changes.record(12, 6746, 2942, 1 / 8)
   * @stability internal
   */
  record(z: number, x: number, y: number, margin: number): void {
    const n = 2 ** z;
    const i = (++this.version % TERRAIN_CACHE_LIMIT) * STRIDE;
    this.bounds[i] = (x - margin) / (2 * n);
    this.bounds[i + 1] = mercatorRow((y + 1 + margin) / n);
    this.bounds[i + 2] = (x + 1 + margin) / (2 * n);
    this.bounds[i + 3] = mercatorRow((y - margin) / n);
  }

  /**
   * 查询网格版本之后的所有变化。历史已覆盖或版本非法时保守重建。
   * @param tile 墨卡托 XYZ 显示坐标。
   * @param revision 该网格最近确认的数据版本。
   * @returns 是否与任意变更闭区间相交，包括日期线对面的过渡带。
   * @example changes.affects({ z: 11, x: 1686, y: 779 }, 0)
   * @stability internal
   */
  affects(tile: TileCoord, revision: number): boolean {
    if (!Number.isSafeInteger(revision) || revision < this.global || revision > this.version ||
      this.version - revision > TERRAIN_CACHE_LIMIT) { return true; }
    const n = 2 ** tile.z;
    const west = wrapTileColumn(tile.x, n) / n, east = west + 1 / n;
    const north = tile.y / n, south = (tile.y + 1) / n;
    for (let v = this.version; v > revision; v--) {
      const i = (v % TERRAIN_CACHE_LIMIT) * STRIDE;
      if (north > this.bounds[i + 3] || south < this.bounds[i + 1]) { continue; }
      // 除主世界外，只有越过 0 或 1 的接缝带可能与另一个世界的网格相交。
      const left = this.bounds[i], right = this.bounds[i + 2];
      if ((west <= right && east >= left) || west - 1 <= right && east - 1 >= left ||
          west + 1 <= right && east + 1 >= left) { return true; }
    }
    return false;
  }
}
