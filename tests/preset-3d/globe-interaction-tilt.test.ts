import { describe, expect, it, vi } from 'vitest';
import { createCamera3D, type Camera3D } from '../../src/packages/camera-3d/src/index.ts';
import { geodeticToECEF, surfaceNormal } from '../../src/packages/core/src/geo/ellipsoid.ts';
import type { Viewport } from '../../src/packages/core/src/index.ts';
import { globeToScreen, screenToGlobe } from '../../src/packages/globe/src/index.ts';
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

function assertHorizonLevelAndNorthUp(camera: ReturnType<typeof createCamera3D>): void {
  const pos = camera.getPosition();
  const lonR = pos.lon * DEG2RAD;
  const latR = pos.lat * DEG2RAD;
  const normal = surfaceNormal(new Float64Array(3), lonR, latR);
  const eastX = -Math.sin(lonR);
  const eastY = Math.cos(lonR);
  const northX = normal[1] * 0 - normal[2] * eastY;
  const northY = normal[2] * eastX - normal[0] * 0;
  const northZ = normal[0] * eastY - normal[1] * eastX;
  const right = camera.getRight();
  const up = camera.getUp();

  // 屏幕右向量必须严格水平（垂直于地表法线）且指向正东，不能产生滚转或 180° 倒置。
  const rightDotNormal = right[0] * normal[0] + right[1] * normal[1] + right[2] * normal[2];
  const rightDotEast = right[0] * eastX + right[1] * eastY;
  const upDotNorth = up[0] * northX + up[1] * northY + up[2] * northZ;
  expect(Math.abs(rightDotNormal)).toBeLessThan(1e-12);
  expect(rightDotEast).toBeGreaterThan(1 - 1e-12);
  expect(upDotNorth).toBeGreaterThan(0.99);
}

describe('Globe3D 左键拖拽南北极万向锁与斜视锚点约束', () => {
  it('默认 constrainedAxis=UNIT_Z 时俯视与斜视向南北极连续拖拽均被钳制且保持正北零滚转', () => {
    const camNorth = createCamera3D({
      position: { lon: 116.4, lat: 60, alt: 12_000_000 },
      pitch: -90 * DEG2RAD,
      bearing: 0,
    });
    const camSouth = createCamera3D({
      position: { lon: 116.4, lat: -60, alt: 12_000_000 },
      pitch: -90 * DEG2RAD,
      bearing: 0,
    });
    const camObliqueNorth = createCamera3D({
      position: { lon: 116.4, lat: 60, alt: 12_000_000 },
      pitch: -45 * DEG2RAD,
      bearing: 0,
    });
    try {
      const north = buildHarness(camNorth, true);
      for (let drag = 0; drag < 6; drag++) {
        north.handlers.onMouseDown({ button: 0, clientX: 640, clientY: 220 } as MouseEvent);
        for (let step = 1; step <= 20; step++) {
          north.handlers.onMouseMove({ button: 0, clientX: 640, clientY: 220 + step * 14 } as MouseEvent);
        }
        north.handlers.onMouseUp({ button: 0, clientX: 640, clientY: 500 } as MouseEvent);
      }
      const northPos = camNorth.getPosition();
      expect(northPos.lat).toBeGreaterThan(85);
      expect(northPos.lat).toBeLessThan(90);
      expect(Math.abs(northPos.lon - 116.4)).toBeLessThan(1e-2);
      assertHorizonLevelAndNorthUp(camNorth);

      // 反向向上拖拽应顺畅离开北极，返回中纬度。
      north.handlers.onMouseDown({ button: 0, clientX: 640, clientY: 460 } as MouseEvent);
      for (let step = 1; step <= 10; step++) {
        north.handlers.onMouseMove({ button: 0, clientX: 640, clientY: 460 - step * 14 } as MouseEvent);
      }
      north.handlers.onMouseUp({ button: 0, clientX: 640, clientY: 320 } as MouseEvent);
      expect(camNorth.getPosition().lat).toBeLessThan(northPos.lat - 5);

      const south = buildHarness(camSouth, true);
      for (let drag = 0; drag < 6; drag++) {
        south.handlers.onMouseDown({ button: 0, clientX: 640, clientY: 500 } as MouseEvent);
        for (let step = 1; step <= 20; step++) {
          south.handlers.onMouseMove({ button: 0, clientX: 640, clientY: 500 - step * 14 } as MouseEvent);
        }
        south.handlers.onMouseUp({ button: 0, clientX: 640, clientY: 220 } as MouseEvent);
      }
      const southPos = camSouth.getPosition();
      expect(southPos.lat).toBeLessThan(-85);
      expect(southPos.lat).toBeGreaterThan(-90);
      expect(Math.abs(southPos.lon - 116.4)).toBeLessThan(1e-2);
      assertHorizonLevelAndNorthUp(camSouth);

      // 斜视视角拖拽至北极时，欧拉角 bearing 与 roll 均严格保持为 0。
      const oblique = buildHarness(camObliqueNorth, true);
      for (let drag = 0; drag < 6; drag++) {
        oblique.handlers.onMouseDown({ button: 0, clientX: 640, clientY: 220 } as MouseEvent);
        for (let step = 1; step <= 20; step++) {
          oblique.handlers.onMouseMove({ button: 0, clientX: 640, clientY: 220 + step * 14 } as MouseEvent);
        }
        oblique.handlers.onMouseUp({ button: 0, clientX: 640, clientY: 500 } as MouseEvent);
      }
      const obliquePos = camObliqueNorth.getPosition();
      const obliqueOrient = camObliqueNorth.getOrientation();
      expect(obliquePos.lat).toBeGreaterThan(85);
      expect(obliquePos.lat).toBeLessThan(90);
      expect(Math.abs(obliquePos.lon - 116.4)).toBeLessThan(1e-2);
      expect(Math.abs(obliqueOrient.bearing)).toBeLessThan(1e-6);
      expect(Math.abs(obliqueOrient.roll)).toBeLessThan(1e-6);
    } finally {
      camNorth.destroy();
      camSouth.destroy();
      camObliqueNorth.destroy();
    }
  });

  it('在保持 UNIT_Z 约束轴与零滚转的同时，斜视左键拖拽地表锚点漂移低于 0.5 px', () => {
    const camera = createCamera3D({
      position: { lon: 116.3974, lat: 39.9093, alt: 2_000_000 },
      pitch: -45 * DEG2RAD,
      bearing: 0,
    });
    try {
      const { handlers } = buildHarness(camera, true);
      const startFrame = computeGlobeCamera(camera, camera.update(0, VIEWPORT), VIEWPORT);
      const anchor = screenToGlobe(520, 350, startFrame.inverseVP_ECEF, VIEWPORT.width, VIEWPORT.height);
      expect(anchor).not.toBeNull();

      handlers.onMouseDown({ button: 0, clientX: 520, clientY: 350 } as MouseEvent);
      let maxDrift = 0;
      for (let i = 1; i <= 12; i++) {
        const x = 520 + 8 * i;
        const y = 350 + 4 * i;
        handlers.onMouseMove({ button: 0, clientX: x, clientY: y } as MouseEvent);
        const frame = computeGlobeCamera(camera, camera.update(0, VIEWPORT), VIEWPORT);
        const screen = globeToScreen(anchor![0], anchor![1], 0, frame);
        expect(screen).not.toBeNull();
        maxDrift = Math.max(maxDrift, Math.hypot(screen![0] - x, screen![1] - y));
      }
      handlers.onMouseUp({ button: 0, clientX: 616, clientY: 398 } as MouseEvent);

      expect(maxDrift).toBeLessThan(0.5);
      expect(Math.abs(camera.getOrientation().roll)).toBeLessThan(1e-6);
    } finally {
      camera.destroy();
    }
  });

  it('显式将 constrainedAxis 设为 null 后恢复无约束 trackball 跨极旋转', () => {
    const camera = createCamera3D({
      position: { lon: 116.4, lat: 70, alt: 12_000_000 },
      pitch: -90 * DEG2RAD,
      bearing: 0,
    });
    camera.setConstrainedAxis(null);
    try {
      const { handlers } = buildHarness(camera, true);
      let crossedOppositeMeridian = false;
      for (let drag = 0; drag < 4; drag++) {
        handlers.onMouseDown({ button: 0, clientX: 640, clientY: 220 } as MouseEvent);
        for (let step = 1; step <= 20; step++) {
          handlers.onMouseMove({ button: 0, clientX: 640, clientY: 220 + step * 14 } as MouseEvent);
          const lonDiff = Math.abs((((camera.getPosition().lon - 116.4 + 540) % 360) - 180));
          if (lonDiff > 120) crossedOppositeMeridian = true;
        }
        handlers.onMouseUp({ button: 0, clientX: 640, clientY: 500 } as MouseEvent);
      }
      expect(crossedOppositeMeridian).toBe(true);
    } finally {
      camera.destroy();
    }
  });
});
