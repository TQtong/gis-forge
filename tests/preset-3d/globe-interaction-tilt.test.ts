import { describe, expect, it, vi } from 'vitest';
import { createCamera3D, type Camera3D } from '../../src/packages/camera-3d/src/index.ts';
import { geodeticToECEF } from '../../src/packages/core/src/geo/ellipsoid.ts';
import type { Viewport } from '../../src/packages/core/src/index.ts';
import { screenToGlobe } from '../../src/packages/globe/src/index.ts';
import { computeGlobeCamera } from '../../src/packages/preset-3d/src/globe-camera.ts';
import { createGlobeMouseHandlers } from '../../src/packages/preset-3d/src/globe-interaction.ts';
import type { GlobeInteractionState } from '../../src/packages/preset-3d/src/globe-types.ts';

const VIEWPORT: Viewport = {
  width: 1280,
  height: 720,
  physicalWidth: 1280,
  physicalHeight: 720,
  pixelRatio: 1,
};
const DEG2RAD = Math.PI / 180;

/**
 * 构建带真实 WGS84 椭球射线求交的 Globe3D 鼠标交互处理器。
 * @param camera 实时 3D 相机实例
 * @param enableTilt 是否启用倾斜与旋转交互
 * @returns 鼠标处理器集合与交互状态对象
 * @example const { handlers } = buildHarness(camera, true)
 */
function buildHarness(camera: Camera3D, enableTilt = true) {
  const canvas = { getBoundingClientRect: () => ({ left: 0, top: 0 }) } as HTMLCanvasElement;
  const state: GlobeInteractionState = {
    isDragging: false, dragButton: -1, orbitPivot: null, orbitDistance: 0, orbitBearing: 0, orbitPitch: 0,
    orbitENU: null, orbitPivotLngRad: 0, orbitPivotLatRad: 0, spinStartScreenX: 0, spinStartScreenY: 0,
    spinLastScreenX: 0, spinLastScreenY: 0, spinStartECEF: null, spinning: false, rotating: false, looking: false,
    tiltLastScreenX: 0, tiltLastScreenY: 0, tiltStartScreenX: 0, tiltStartScreenY: 0, tiltCenter: null,
    tiltOnEllipsoid: false, zoomMouseStartX: -1, zoomMouseStartY: -1, zoomWorldPosition: null,
    useZoomWorldPosition: false, zoomingOnVector: false, rotatingZoom: false,
  };
  const handlers = createGlobeMouseHandlers(
    camera,
    { enableRotate: true, enableZoom: true, enableTilt },
    state,
    { isDestroyed: () => false },
    (sx, sy) => {
      const frame = computeGlobeCamera(camera, camera.update(0, VIEWPORT), VIEWPORT);
      const hit = screenToGlobe(sx, sy, frame.inverseVP_ECEF, VIEWPORT.width, VIEWPORT.height);
      return hit && geodeticToECEF(new Float64Array(3), hit[0] * DEG2RAD, hit[1] * DEG2RAD, 0);
    },
    () => VIEWPORT,
    canvas,
  );
  return { handlers, state };
}

describe('Globe3D 中键与右键倾斜交互', () => {
  it('右键拖拽产生与中键拖拽完全一致的 3D 倾斜与方位旋转', () => {
    const camMiddle = createCamera3D({
      position: { lon: 116.3974, lat: 39.9093, alt: 500_000 },
      pitch: -75 * DEG2RAD,
      bearing: 0,
    });
    const camRight = createCamera3D({
      position: { lon: 116.3974, lat: 39.9093, alt: 500_000 },
      pitch: -75 * DEG2RAD,
      bearing: 0,
    });
    try {
      const mid = buildHarness(camMiddle, true);
      const right = buildHarness(camRight, true);

      const runDrag = (handlers: ReturnType<typeof buildHarness>['handlers'], button: number) => {
        handlers.onMouseDown({ button, clientX: 640, clientY: 360 } as MouseEvent);
        handlers.onMouseMove({ button, clientX: 720, clientY: 420 } as MouseEvent);
        handlers.onMouseUp({ button, clientX: 720, clientY: 420 } as MouseEvent);
      };

      const initialOrient = camRight.getOrientation();
      runDrag(mid.handlers, 1);
      runDrag(right.handlers, 2);

      const midOrient = camMiddle.getOrientation();
      const rightOrient = camRight.getOrientation();
      expect(rightOrient.bearing).toBeCloseTo(midOrient.bearing, 8);
      expect(rightOrient.pitch).toBeCloseTo(midOrient.pitch, 8);
      // 确认姿态确实发生了显著倾斜与旋转变化。
      expect(Math.abs(rightOrient.pitch - initialOrient.pitch)).toBeGreaterThan(0.05);
      expect(Math.abs(rightOrient.bearing - initialOrient.bearing)).toBeGreaterThan(0.01);

      const preventDefault = vi.fn();
      right.handlers.onContextMenu({ preventDefault } as unknown as Event);
      expect(preventDefault).toHaveBeenCalledTimes(1);
    } finally {
      camMiddle.destroy();
      camRight.destroy();
    }
  });

  it('关闭 enableTilt 时忽略中键与右键拖拽', () => {
    const camera = createCamera3D({
      position: { lon: 116.3974, lat: 39.9093, alt: 500_000 },
      pitch: -75 * DEG2RAD,
      bearing: 0,
    });
    try {
      const { handlers, state } = buildHarness(camera, false);
      const before = camera.getOrientation();
      for (const button of [1, 2]) {
        handlers.onMouseDown({ button, clientX: 640, clientY: 360 } as MouseEvent);
        expect(state.isDragging).toBe(false);
        handlers.onMouseMove({ button, clientX: 740, clientY: 440 } as MouseEvent);
        handlers.onMouseUp({ button, clientX: 740, clientY: 440 } as MouseEvent);
      }
      const after = camera.getOrientation();
      expect(after.bearing).toBeCloseTo(before.bearing, 8);
      expect(after.pitch).toBeCloseTo(before.pitch, 8);
    } finally {
      camera.destroy();
    }
  });
});
