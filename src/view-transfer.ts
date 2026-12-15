import type { Camera3D } from './packages/camera-3d/src/index.ts';
import type { Map25D } from './packages/preset-25d/src/index.ts';
import type { Map2D } from './packages/preset-2d/src/index.ts';
import {
    TILE_SIZE, clampLatitude, computeGlobeClipPlanes, ecefToGeodetic, groundResolution,
    intersectWGS84Segment, lngLatToPixel, surfaceNormal,
} from './packages/core/src/geo/index.ts';

/** 主页跨模式保留的地表视图。独立于引擎实例和每帧复用的相机对象。 */
export interface SurfaceView {
    /** 屏幕中心地表点，经纬度（度）。 */
    readonly center: [number, number];
    /** 屏幕横向一个 CSS 像素在中心切面覆盖的地面距离（米）。 */
    readonly resolution: number;
    /** 屏幕朝向，自正北顺时针（度）。 */
    readonly bearing: number;
    /** 相对正俯视的倾角（度），平面正交模式保留上次可旋转视图的值。 */
    readonly pitch: number;
}

/** 一个引擎实例的启动和销毁边界。 */
interface ViewSession {
    /** 为已就绪实例恢复视图并接入事件。 */
    readonly connect: () => void;
    /** 在实例仍可读取时保存相机。 */
    readonly remember: () => void;
    /** 解绑当前实例事件并回收实例。 */
    readonly release: () => void;
    /** 只向仍在当前页面的实例报告错误。 */
    readonly fail: (cause: unknown) => void;
}

/**
 * 只有成功接入且没有失败的实例可以覆盖上次视图。取消、失败和重复清理只释放一次。
 * @param ready 当前实例的初始化结果。
 * @param session 当前实例的回调。
 * @returns 模式清理函数和设备错误处理函数。
 * @stability internal
 * @example const { teardown } = watchReadyView(map.ready(), handlers)
 */
export function watchReadyView(ready: Promise<void>, session: ViewSession): {
    /** 离开模式时调用。 */
    teardown: () => void;
    /** 设备丢失时停止当前实例。 */
    fail: (cause: unknown) => void;
} {
    let cancelled = false, connected = false;
    const teardown = (): void => {
        if (cancelled) return;
        cancelled = true;
        try {
            if (connected) session.remember();
        } finally {
            session.release();
        }
    };
    const fail = (cause: unknown): void => {
        if (cancelled) return;
        connected = false;
        try { session.fail(cause); } finally { teardown(); }
    };
    void ready.then(() => {
        if (cancelled) return;
        session.connect();
        connected = true;
    }).catch(fail);
    return { teardown, fail };
}

/** 角度转弧度，供相机控制器与 L0 椭球接口使用。 */
const RAD = Math.PI / 180;
/** 主页 Map25D 的俯仰上限，避开地平线的投影奇点。 */
export const APP_MAX_PITCH = 85;
/** Map2D 和 Map25D 的默认可用缩放范围。 */
const MIN_ZOOM = 0;
/** 两种平面预设共享的最高层级。 */
const MAX_ZOOM = 22;
/** 仅在碰撞高度越界时按斜距二分，地球尺度下足以达到微米级精度。 */
const RANGE_STEPS = 48;

/**
 * 捕获平面视图。地形相机可能因碰撞抬高，用中心附近一像素的实际反投影校正尺度。
 * @param map 已就绪的平面预设。
 * @param previous 进入正交模式前的视图，用于恢复该模式不能表达的朝向。
 * @returns 可跨实例保存的视图。
 * @stability internal
 * @example const view = capturePlanarView(map, previous)
 */
export function capturePlanarView(map: Map2D | Map25D, previous?: SurfaceView): SurfaceView {
    const center = map.getCenter();
    const resolution = groundResolution(center[1], map.getZoom());
    if (!('getPitch' in map)) {
        return { center, resolution, bearing: previous?.bearing ?? 0, pitch: previous?.pitch ?? 0 };
    }

    const orientation = { bearing: map.getBearing(), pitch: map.getPitch() };
    const { width, height } = map.getCanvas().getBoundingClientRect();
    if (width > 1 && height > 0) {
        const x = width / 2, y = height / 2;
        const focus = map.unproject([x, y]);
        const left = map.unproject([x - 0.5, y]);
        const right = map.unproject([x + 0.5, y]);

        // 在 zoom 0 的同一世界副本中量距，避免反经线两侧误差接近整周。
        const a = lngLatToPixel(new Float64Array(2), left[0], left[1], 0);
        const b = lngLatToPixel(new Float64Array(2), right[0], right[1], 0);
        const dx = b[0] - a[0];
        const span = Math.hypot(dx - Math.round(dx / TILE_SIZE) * TILE_SIZE, b[1] - a[1]);
        const measured = span * groundResolution(focus[1], 0);
        if (Number.isFinite(measured) && measured > 0) return { center: focus, resolution: measured, ...orientation };
    }
    // 隐藏容器或两条射线都没有命中时，使用预设的相机目标与名义缩放。
    return { center, resolution, ...orientation };
}

/**
 * 将中心地面尺度换算为引擎 Mercator 缩放。只在平面端裁剪两极。
 * @param view 上轮就绪视图。
 * @returns Map2D 和 Map25D 共用的构造参数。
 * @stability internal
 * @example const { center, zoom } = planarOptions(view)
 */
export function planarOptions(view: SurfaceView): { center: [number, number]; zoom: number } {
    const lat = clampLatitude(view.center[1]);
    const zoom = Math.log2(groundResolution(lat, 0) / view.resolution);
    return { center: [view.center[0], lat], zoom: Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, zoom)) };
}

/**
 * 由当前纵向视场角和 CSS 高度求屏幕焦距，宽高比已在地球透视矩阵中处理。
 * @param camera 地球相机。
 * @param height 容器 clientHeight，不能使用物理缓冲区高度。
 * @returns CSS 像素焦距，视口或投影不可用时为 0。
 * @example focalLength(camera, 800)
 */
function focalLength(camera: Camera3D, height: number): number {
    const fov = camera.state.fov;
    return Number.isFinite(height) && height > 0 && fov > 0 && fov < Math.PI
        ? height / (2 * Math.tan(fov / 2)) : 0;
}

/**
 * 捕获当前 ECEF 相机对准的地表位置、朝向与中心横向尺度。
 * @param camera 地球相机，使用实时向量避免读取上一帧的旧交点。
 * @param height 当前容器 CSS 高度。
 * @returns 地表视图。中心朝天时回退到眼点正下方，零尺寸时保留此前快照。
 * @stability internal
 * @example const view = captureGlobeView(globe.camera, element.clientHeight)
 */
export function captureGlobeView(camera: Camera3D, height: number): SurfaceView | undefined {
    const focal = focalLength(camera, height);
    if (!(focal > 0)) return undefined;
    const eye = camera.getPositionECEF(), dir = camera.getDirection(), right = camera.getRight();
    // 沿光轴使用与地球渲染一致的有限近远面，不能拾取视锥外地表。
    const position = camera.getPosition();
    const [near, far] = computeGlobeClipPlanes(new Float64Array(3), position.alt);
    const start = new Float64Array(3), end = new Float64Array(3);
    for (let i = 0; i < 3; i++) {
        start[i] = eye[i] + near * dir[i];
        end[i] = eye[i] + far * dir[i];
    }
    const hit = intersectWGS84Segment(new Float64Array(3), start, end);
    if (!hit) {
        const { lon, lat, alt } = position;
        const bearing = camera.getOrientation().bearing / RAD;
        if (![lon, lat, alt, bearing].every(Number.isFinite) || alt <= 0) return undefined;
        return { center: [lon, lat], resolution: alt / focal, bearing, pitch: 0 };
    }

    const [lon, lat] = ecefToGeodetic(new Float64Array(3), hit[0], hit[1], hit[2]);
    const normal = surfaceNormal(new Float64Array(3), lon, lat);
    const down = -(dir[0] * normal[0] + dir[1] * normal[1] + dir[2] * normal[2]);
    // 含滚转时相机右向量不一定在切面上。沿视线投到切面，得到屏幕向右的地面导数。
    const offset = down > Number.EPSILON
        ? (right[0] * normal[0] + right[1] * normal[1] + right[2] * normal[2]) / down : 0;
    const x = right[0] + offset * dir[0], y = right[1] + offset * dir[1], z = right[2] + offset * dir[2];
    const east = y * Math.cos(lon) - x * Math.sin(lon);
    const north = z * Math.cos(lat) - (x * Math.cos(lon) + y * Math.sin(lon)) * Math.sin(lat);

    const range = Math.hypot(eye[0] - hit[0], eye[1] - hit[1], eye[2] - hit[2]);
    const resolution = range * Math.hypot(east, north) / focal;
    if (!Number.isFinite(resolution) || resolution <= 0) return undefined;
    // 用切向分量和法向分量联合求角，避免正俯视时 acos 在 1 附近放大舍入误差。
    const horizontal = Math.hypot(dir[0] + down * normal[0], dir[1] + down * normal[1], dir[2] + down * normal[2]);
    return {
        center: [lon / RAD, lat / RAD], resolution, bearing: Math.atan2(-north, east) / RAD,
        pitch: Math.min(APP_MAX_PITCH, Math.atan2(horizontal, down) / RAD),
    };
}

/**
 * 让地球相机瞄准保存的地表点。高度越界时沿同一视线调整斜距，不搬动目标。
 * @param camera 新的地球相机。
 * @param height 容器 CSS 高度。
 * @param view 上次就绪的视图。
 * @returns 视口和尺度可用且已应用时为 true。
 * @stability internal
 * @example restoreGlobeView(globe.camera, element.clientHeight, view)
 */
export function restoreGlobeView(camera: Camera3D, height: number, view: SurfaceView): boolean {
    const range = focalLength(camera, height) * view.resolution;
    if (!Number.isFinite(range) || range <= 0) return false;
    const [lon, lat] = view.center;
    const pitch = Math.max(0, Math.min(APP_MAX_PITCH, view.pitch)) * RAD;
    const minimum = camera.effectiveMinAltitude, maximum = camera.maximumZoomDistance;

    // 正俯视时视线与法线平行，不能靠两者叉乘来构造相机右向量。
    if (Math.sin(pitch) <= Math.sqrt(Number.EPSILON)) {
        camera.setPosition(lon, lat, Math.max(minimum, Math.min(maximum, range)));
        camera.setOrientation(view.bearing * RAD, -Math.PI / 2, 0);
        return true;
    }
    const target: [number, number, number] = [lon, lat, 0];
    // lookAt 的 bearing 描述从目标指向眼点的方位，和屏幕向上相差半周。
    const offset = { bearing: view.bearing * RAD + Math.PI, pitch: pitch - Math.PI / 2, range };
    camera.lookAt(target, offset);
    const altitude = camera.getPosition().alt;
    if (altitude >= minimum && altitude <= maximum) return true;

    // 自凸椭球向外，高度沿此射线单调增加，且至少等于斜距的法向分量。
    const limit = altitude < minimum ? minimum : maximum;
    let low = 0, high = limit / Math.cos(pitch);
    for (let step = 0; step < RANGE_STEPS; step++) {
        offset.range = (low + high) / 2;
        camera.lookAt(target, offset);
        if (camera.getPosition().alt < limit) low = offset.range;
        else high = offset.range;
    }
    offset.range = altitude < minimum ? high : low;
    camera.lookAt(target, offset);
    return true;
}
