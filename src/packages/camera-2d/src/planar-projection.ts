import type { BBox2D } from '../../core/src/math/bbox.ts';
import { TILE_SIZE, clampLatitude, lngLatToPixel, pixelToLngLat } from '../../core/src/geo/mercator.ts';
import { wrapLongitude } from '../../core/src/math/trigonometry.ts';

/**
 * 在双精度世界像素中执行平面投影。每台相机独占临时向量，输出总是独立坐标。
 * @stability internal
 * @example const projection = new PlanarProjection()
 */
export class PlanarProjection {
    /** 相机中心世界像素，原点在左上。 */
    private readonly origin = new Float64Array(2);
    /** 用于投影或反投影的临时坐标。 */
    private readonly point = new Float64Array(2);
    /** 拖动前的地面点，单位与 origin 一致。 */
    private readonly anchor = new Float64Array(2);

    /**
     * 投影到相对屏幕中心的 CSS 像素，选择离相机最近的世界副本。
     * @param center - 中心经纬度，度
     * @param zoom - 连续缩放级别
     * @param location - 待投影经纬度，度
     * @returns 相机相对像素
     * @example projection.offset([179, 0], 4, [-179, 0])
     * @stability internal
     */
    public offset(center: [number, number], zoom: number, location: [number, number]): [number, number] {
        // 经度差先环绕，避免在日期线两侧减出整个世界的宽度。
        const delta = wrapLongitude(location[0] - center[0]);
        lngLatToPixel(this.origin, center[0], center[1], zoom);
        lngLatToPixel(this.point, center[0] + delta, location[1], zoom);
        return [this.point[0] - this.origin[0], this.point[1] - this.origin[1]];
    }

    /**
     * 将相机相对像素反投影到连续的地理空间，保留跨线的经度次序。
     * @param center - 中心经纬度，度
     * @param zoom - 连续缩放级别
     * @param dx - 向右的 CSS 像素数
     * @param dy - 向下的 CSS 像素数
     * @returns 未环绕的经纬度，度
     * @example projection.location([179, 0], 4, 100, 0)
     * @stability internal
     */
    public location(center: [number, number], zoom: number, dx: number, dy: number): [number, number] {
        lngLatToPixel(this.origin, center[0], center[1], zoom);
        pixelToLngLat(this.point, this.origin[0] + dx, this.origin[1] + dy, zoom);
        return [this.point[0], this.point[1]];
    }

    /**
     * 在同一缩放级别下平移相机，使指针下的地理点重新对齐锚点。
     * @param center - 当前中心，度
     * @param zoom - 目标缩放级别
     * @param before - 原地理锚点，度
     * @param after - 移动指针或缩放后命中的地理点，度
     * @returns 规范化中心。任一交点缺失时保持原中心
     * @example projection.align([0, 60], 4, [0, 65], [0, 63])
     * @stability internal
     */
    public align(center: [number, number], zoom: number, before: [number, number] | null,
        after: [number, number] | null): [number, number] {
        if (!before || !after || !before.every(Number.isFinite) || !after.every(Number.isFinite)) return center;

        // 经度是线性的。纬度必须先转换到相同尺度的墨卡托像素再求差。
        lngLatToPixel(this.origin, center[0], center[1], zoom);
        lngLatToPixel(this.anchor, before[0], before[1], zoom);
        lngLatToPixel(this.point, after[0], after[1], zoom);
        const dy = this.anchor[1] - this.point[1];

        // 仅截断最终中心，保证合法纬度和跨日期线后的连续操作。
        pixelToLngLat(this.point, this.origin[0], this.origin[1] + dy, zoom);
        return [wrapLongitude(center[0] + (before[0] - after[0])), dy === 0 ? center[1] : clampLatitude(this.point[1])];
    }

    /**
     * 计算正交视口覆盖的地理范围。跨日期线时经度保持连续，宽于一周时返回整个世界。
     * @param center - 当前中心，度
     * @param zoom - 连续缩放级别
     * @param width - 视口宽度，CSS 像素
     * @param height - 视口高度，CSS 像素
     * @returns 裁切到墨卡托有效纬度的包围盒
     * @example projection.bounds([0, 0], 4, 1200, 800)
     * @stability internal
     */
    public bounds(center: [number, number], zoom: number, width: number, height: number): BBox2D {
        const [west, north] = this.location(center, zoom, -width / 2, -height / 2);
        const [east, south] = this.location(center, zoom, width / 2, height / 2);
        const wholeWorld = width >= TILE_SIZE * 2 ** zoom;
        return { west: wholeWorld ? -180 : west, east: wholeWorld ? 180 : east,
            north: clampLatitude(north), south: clampLatitude(south) };
    }

    /**
     * 从两角在零级世界中的像素跨度直接解出合适的连续缩放和中心。
     * @param bounds - 经纬度范围，允许 west 大于 east 表示跨线
     * @param width - 扣除边距后的 CSS 宽度
     * @param height - 扣除边距后的 CSS 高度
     * @param dx - 可用区域中心相对视口中心的水平偏移，CSS 像素
     * @param dy - 可用区域中心相对视口中心的垂直偏移，CSS 像素
     * @param minZoom - 最小可用级别
     * @param maxZoom - 最大可用级别
     * @returns 相机目标，非法或退化范围返回 null
     * @example projection.fit(view, 800, 600, 0, 0, 0, 22)
     * @stability internal
     */
    public fit(bounds: BBox2D, width: number, height: number, dx: number, dy: number,
        minZoom: number, maxZoom: number): { center: [number, number]; zoom: number } | null {
        if (!bounds || ![bounds.west, bounds.east, bounds.north, bounds.south, width, height,
            dx, dy, minZoom, maxZoom].every(Number.isFinite) || width <= 0 || height <= 0 ||
            minZoom > maxZoom || bounds.south < -90 || bounds.north > 90) return null;

        // 统一两种跨线写法，然后将包围盒放在同一连续世界中。
        const span = bounds.east - bounds.west;
        const degrees = span < 0 ? span + 360 : span;
        if (degrees <= 0 || degrees > 360) return null;
        const west = wrapLongitude(bounds.west);
        lngLatToPixel(this.origin, west, bounds.north, 0);
        lngLatToPixel(this.point, west + degrees, bounds.south, 0);

        // Y 轴向南，负跨度或极区裁剪后退化的范围无法适配。
        const xSpan = this.point[0] - this.origin[0];
        const ySpan = this.point[1] - this.origin[1];
        if (xSpan <= 0 || ySpan <= 0) return null;
        const ideal = Math.log2(Math.min(width / xSpan, height / ySpan));
        const zoom = Math.max(minZoom, Math.min(maxZoom, ideal));

        // 最终级别受限后再换算边距，否则 maxZoom 会将目标推离可用区域中心。
        const scale = 2 ** zoom;
        pixelToLngLat(this.anchor, this.origin[0] + xSpan / 2 - dx / scale,
            this.origin[1] + ySpan / 2 - dy / scale, 0);
        return { center: [wrapLongitude(this.anchor[0]), clampLatitude(this.anchor[1])], zoom };
    }
}
