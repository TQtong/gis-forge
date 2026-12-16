/** A terrain source supplies elevations to the single raster surface; it never draws a second map. */
export interface TerrainSurfaceSource {
  /** Conservative source elevation bounds in metres, before exaggeration. */
  readonly elevationRange: readonly [number, number];
  readonly revision: number;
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
