import type { TileCoord } from '../../core/src/types/tile.ts';

/** A terrain source supplies elevations to the single raster surface; it never draws a second map. */
export interface TerrainSurfaceSource {
  /** True when metadata and required tiles have settled. A null sample can then denote uncovered ground. */
  readonly isLoaded?: boolean;
  /**
   * Keep one immutable set of decoded grids for a multi-frame terrain build.
   * @returns Sampling state for the current revision, released with the build.
   * @example const snapshot = terrain.captureSurface?.()
   * @stability internal
   */
  captureSurface?(): TerrainSurfaceSource;
  /**
   * Is a local preview or an initial elevation sample still outstanding?
   * @param lon Longitude in degrees.
   * @param lat Latitude in degrees.
   * @returns False for known gaps outside the available coverage.
   * @example terrain.pendingAt?.(110, 34)
   * @stability internal
   */
  pendingAt?(lon: number, lat: number): boolean;
  /** Conservative source elevation bounds in metres, before exaggeration. */
  readonly elevationRange: readonly [number, number];
  /** 每次数据覆盖或全局高程参数改变后递增（CPU 烘焙网格依据此版本重建）。 */
  readonly revision: number;
  /** 仅在原始 DEM 覆盖增删或图层可见性切换时递增；GPU 位移管线实时响应夸张/光照，无需重建高度缓冲。 */
  readonly geometryRevision?: number;
  /**
   * 判断上次生成网格后是否有变化影响该墨卡托瓦片。无法证明未变化时必须返回 true。
   * @param tile 墨卡托 XYZ 显示坐标，列可跨世界。
   * @param revision 该网格确认过的最近数据版本。
   * @returns 是否需要重新采样。未实现此方法的源沿用全局版本失效策略。
   * @example source.affectsTileSince?.({ x: 0, y: 1, z: 2 }, 5)
   * @stability internal
   */
  affectsTileSince?(tile: TileCoord, revision: number): boolean;
  /**
   * 判断原始 DEM 高度自指定 `geometryRevision` 以来是否影响到该墨卡托瓦片（忽略纯夸张/光照变化）。
   * @param tile 墨卡托 XYZ 显示坐标，列可跨世界。
   * @param geometryRevision 该高度缓冲确认过的最近原始高程版本。
   * @returns 是否需要重新采样该瓦片的原始高程场。
   * @example source.affectsGeometrySince?.({ x: 0, y: 1, z: 2 }, 3)
   * @stability internal
   */
  affectsGeometrySince?(tile: TileCoord, geometryRevision: number): boolean;
  readonly exaggeration: number;
  readonly hillshade: number;
  readonly lightDirection: readonly [number, number, number];
  /**
   * 采样地理高程。默认保持原始精度，允许显示网格在异级邻接处平滑过渡。
   * @param lng 经度，度。
   * @param lat 纬度，度。
   * @param mode 仅地表网格使用 surface。省略时返回最细可用样本。
   * @returns 未夸张的米制高度，无覆盖时为 null。
   * @example source.sampleElevation(116.4, 39.9, 'surface')
   * @stability internal
   */
  sampleElevation(lng: number, lat: number, mode?: 'surface'): number | null;
}
