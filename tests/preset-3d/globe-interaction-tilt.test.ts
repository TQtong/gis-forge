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
 * @param enableZoom 是否启用滚轮与右键拖拽缩放交互
 * @returns 鼠标处理器集合与交互状态对象
 * @example const { handlers } = buildHarness(camera, true, true)
 */
function buildHarness(camera: Camera3D, enableTilt = true, enableZoom = true) {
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
    { enableRotate: true, enableZoom, enableTilt },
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

describe('Globe3D 鼠标键位分工（对标 CesiumJS：右键缩放、中键与 Ctrl+拖拽倾斜旋转）', () => {
  it('右键拖拽向下放大、向上缩小，保持俯仰/方位不变，且仅拖拽时抑制 contextmenu', () => {
    const camera = createCamera3D({
      position: { lon: 116.3974, lat: 39.9093, alt: 1_000_000 },
      pitch: -75 * DEG2RAD,
      bearing: 0,
    });
    try {
      const { handlers } = buildHarness(camera, true, true);
      const beforePos = camera.getPosition();
      const beforeOrient = camera.getOrientation();

      // 普通右键单击（无位移）：不改变高度，不阻止 contextmenu。
      handlers.onMouseDown({ button: 2, clientX: 640, clientY: 360 } as MouseEvent);
      handlers.onMouseUp({ button: 2, clientX: 640, clientY: 360 } as MouseEvent);
      const clickPrevent = vi.fn();
      handlers.onContextMenu({ preventDefault: clickPrevent } as unknown as Event);
      expect(clickPrevent).not.toHaveBeenCalled();
      expect(camera.getPosition().alt).toBeCloseTo(beforePos.alt, 2);

      // 右键向下拖拽：放大（海拔降低），bearing/pitch 保持不变，抑制 contextmenu。
      handlers.onMouseDown({ button: 2, clientX: 640, clientY: 360 } as MouseEvent);
      for (let i = 1; i <= 5; i++) {
        handlers.onMouseMove({ button: 2, clientX: 640, clientY: 360 + i * 20 } as MouseEvent);
      }
      handlers.onMouseUp({ button: 2, clientX: 640, clientY: 460 } as MouseEvent);
      const zoomedInAlt = camera.getPosition().alt;
      expect(zoomedInAlt).toBeLessThan(beforePos.alt * 0.8);
      expect(camera.getOrientation().bearing).toBeCloseTo(beforeOrient.bearing, 5);
      expect(camera.getOrientation().pitch).toBeCloseTo(beforeOrient.pitch, 5);

      const dragPrevent = vi.fn();
      handlers.onContextMenu({ preventDefault: dragPrevent } as unknown as Event);
      expect(dragPrevent).toHaveBeenCalledTimes(1);

      // 右键向上拖拽：缩小（海拔升高），bearing/pitch 仍不变。
      handlers.onMouseDown({ button: 2, clientX: 640, clientY: 460 } as MouseEvent);
      for (let i = 1; i <= 5; i++) {
        handlers.onMouseMove({ button: 2, clientX: 640, clientY: 460 - i * 20 } as MouseEvent);
      }
      handlers.onMouseUp({ button: 2, clientX: 640, clientY: 360 } as MouseEvent);
      expect(camera.getPosition().alt).toBeGreaterThan(zoomedInAlt * 1.2);
      expect(camera.getOrientation().bearing).toBeCloseTo(beforeOrient.bearing, 5);
      expect(camera.getOrientation().pitch).toBeCloseTo(beforeOrient.pitch, 5);
    } finally {
      camera.destroy();
    }
  });

  it('中键、Ctrl+左键与 Ctrl+右键拖拽产生完全一致的 3D 倾斜与方位旋转', () => {
    const createCam = () => createCamera3D({
      position: { lon: 116.3974, lat: 39.9093, alt: 500_000 },
      pitch: -75 * DEG2RAD,
      bearing: 0,
    });
    const camMiddle = createCam();
    const camCtrlLeft = createCam();
    const camCtrlRight = createCam();
    try {
      const mid = buildHarness(camMiddle, true, true);
      const ctrlLeft = buildHarness(camCtrlLeft, true, true);
      const ctrlRight = buildHarness(camCtrlRight, true, true);

      const runDrag = (
        handlers: ReturnType<typeof buildHarness>['handlers'],
        button: number,
        ctrlKey: boolean,
      ) => {
        const preventDefault = vi.fn();
        handlers.onMouseDown({ button, ctrlKey, clientX: 640, clientY: 360, preventDefault } as unknown as MouseEvent);
        handlers.onMouseMove({ button, ctrlKey, clientX: 720, clientY: 420 } as MouseEvent);
        handlers.onMouseUp({ button, ctrlKey, clientX: 720, clientY: 420 } as MouseEvent);
        return preventDefault;
      };

      const initialOrient = camMiddle.getOrientation();
      const midPrevent = runDrag(mid.handlers, 1, false);
      runDrag(ctrlLeft.handlers, 0, true);
      runDrag(ctrlRight.handlers, 2, true);

      expect(midPrevent).toHaveBeenCalledTimes(1);
      const midOrient = camMiddle.getOrientation();
      const ctrlLeftOrient = camCtrlLeft.getOrientation();
      const ctrlRightOrient = camCtrlRight.getOrientation();

      expect(ctrlLeftOrient.bearing).toBeCloseTo(midOrient.bearing, 8);
      expect(ctrlLeftOrient.pitch).toBeCloseTo(midOrient.pitch, 8);
      expect(ctrlRightOrient.bearing).toBeCloseTo(midOrient.bearing, 8);
      expect(ctrlRightOrient.pitch).toBeCloseTo(midOrient.pitch, 8);
      expect(Math.abs(midOrient.pitch - initialOrient.pitch)).toBeGreaterThan(0.05);
      expect(Math.abs(midOrient.bearing - initialOrient.bearing)).toBeGreaterThan(0.01);

      // Ctrl+右键拖拽完成后抑制 contextmenu。
      const ctxPrevent = vi.fn();
      ctrlRight.handlers.onContextMenu({ preventDefault: ctxPrevent } as unknown as Event);
      expect(ctxPrevent).toHaveBeenCalledTimes(1);
    } finally {
      camMiddle.destroy();
      camCtrlLeft.destroy();
      camCtrlRight.destroy();
    }
  });

  it('独立遵守 enableTilt 与 enableZoom 开关', () => {
    const camNoTilt = createCamera3D({
      position: { lon: 116.3974, lat: 39.9093, alt: 500_000 },
      pitch: -75 * DEG2RAD,
      bearing: 0,
    });
    const camNoZoom = createCamera3D({
      position: { lon: 116.3974, lat: 39.9093, alt: 500_000 },
      pitch: -75 * DEG2RAD,
      bearing: 0,
    });
    try {
      const noTilt = buildHarness(camNoTilt, false, true);
      const beforeOrient = camNoTilt.getOrientation();
      for (const [button, ctrlKey] of [[1, false], [0, true], [2, true]] as const) {
        noTilt.handlers.onMouseDown({ button, ctrlKey, clientX: 640, clientY: 360 } as MouseEvent);
        expect(noTilt.state.isDragging).toBe(false);
        noTilt.handlers.onMouseMove({ button, ctrlKey, clientX: 740, clientY: 440 } as MouseEvent);
        noTilt.handlers.onMouseUp({ button, ctrlKey, clientX: 740, clientY: 440 } as MouseEvent);
      }
      expect(camNoTilt.getOrientation().bearing).toBeCloseTo(beforeOrient.bearing, 8);
      expect(camNoTilt.getOrientation().pitch).toBeCloseTo(beforeOrient.pitch, 8);

      // 关闭 enableTilt 时右键拖拽缩放仍可用。
      const altBefore = camNoTilt.getPosition().alt;
      noTilt.handlers.onMouseDown({ button: 2, clientX: 640, clientY: 360 } as MouseEvent);
      noTilt.handlers.onMouseMove({ button: 2, clientX: 640, clientY: 440 } as MouseEvent);
      noTilt.handlers.onMouseUp({ button: 2, clientX: 640, clientY: 440 } as MouseEvent);
      expect(camNoTilt.getPosition().alt).toBeLessThan(altBefore * 0.9);

      // 关闭 enableZoom 时忽略右键拖拽缩放，但不影响中键倾斜。
      const noZoom = buildHarness(camNoZoom, true, false);
      const zAltBefore = camNoZoom.getPosition().alt;
      noZoom.handlers.onMouseDown({ button: 2, clientX: 640, clientY: 360 } as MouseEvent);
      expect(noZoom.state.isDragging).toBe(false);
      noZoom.handlers.onMouseMove({ button: 2, clientX: 640, clientY: 440 } as MouseEvent);
      noZoom.handlers.onMouseUp({ button: 2, clientX: 640, clientY: 440 } as MouseEvent);
      expect(camNoZoom.getPosition().alt).toBeCloseTo(zAltBefore, 4);
    } finally {
      camNoTilt.destroy();
      camNoZoom.destroy();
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

  it('在南北极锁位置支持绕极 360° 顺滑旋转、上下侧反向自旋且擦极拖拽不掉纬不产生 NaN', () => {
    for (const sign of [1, -1] as const) {
      const camera = createCamera3D({
        position: { lon: 0, lat: sign * 89.2, alt: 12_000_000 },
        pitch: -90 * DEG2RAD,
        bearing: 0,
      });
      try {
        const { handlers } = buildHarness(camera, true);
        const startFrame = computeGlobeCamera(camera, camera.update(0, VIEWPORT), VIEWPORT);
        const poleScreen = globeToScreen(0, sign * 90, 0, startFrame);
        expect(poleScreen).not.toBeNull();

        // 1. 绕极点 R = 100 px 连续画满 360°：不得在 3 点 / 9 点处掉纬度，且总经度变化接近 ±360°。
        const radius = 100;
        let totalLon = 0;
        let minAbsLat = 90;
        let prevLon = camera.getPosition().lon;
        const startX = poleScreen![0] + radius;
        const startY = poleScreen![1];
        handlers.onMouseDown({ button: 0, clientX: startX, clientY: startY } as MouseEvent);
        for (let s = 1; s <= 24; s++) {
          const angle = (s / 24) * Math.PI * 2;
          const x = poleScreen![0] + radius * Math.cos(angle);
          const y = poleScreen![1] + radius * Math.sin(angle);
          handlers.onMouseMove({ button: 0, clientX: x, clientY: y } as MouseEvent);
          const pos = camera.getPosition();
          expect(Number.isFinite(pos.lon)).toBe(true);
          expect(Number.isFinite(pos.lat)).toBe(true);
          const dLon = ((pos.lon - prevLon + 540) % 360) - 180;
          totalLon += dLon;
          minAbsLat = Math.min(minAbsLat, Math.abs(pos.lat));
          prevLon = pos.lon;
        }
        handlers.onMouseUp({ button: 0, clientX: startX, clientY: startY } as MouseEvent);

        expect(Math.abs(totalLon)).toBeGreaterThan(350);
        expect(Math.abs(totalLon)).toBeLessThan(370);
        expect(Math.sign(totalLon)).toBe(sign);
        expect(minAbsLat).toBeGreaterThan(88);
        assertHorizonLevelAndNorthUp(camera);

        // 2. 在精确极点像素上起拖并垂直滑动，不得产生 NaN 或 180° 突跳。
        const beforeExactLon = camera.getPosition().lon;
        handlers.onMouseDown({ button: 0, clientX: poleScreen![0], clientY: poleScreen![1] } as MouseEvent);
        handlers.onMouseMove({ button: 0, clientX: poleScreen![0], clientY: poleScreen![1] + sign * 24 } as MouseEvent);
        handlers.onMouseUp({ button: 0, clientX: poleScreen![0], clientY: poleScreen![1] + sign * 24 } as MouseEvent);
        const afterExact = camera.getPosition();
        expect(Number.isFinite(afterExact.lon)).toBe(true);
        expect(Number.isFinite(afterExact.lat)).toBe(true);
        expect(Math.abs(((afterExact.lon - beforeExactLon + 540) % 360) - 180)).toBeLessThan(5);
      } finally {
        camera.destroy();
      }
    }

    // 3. 北极上方（极点对侧）与下方（相机同侧）向右拖拽必须沿相反方向旋转。
    const camAbove = createCamera3D({
      position: { lon: 0, lat: 88, alt: 12_000_000 },
      pitch: -90 * DEG2RAD,
      bearing: 0,
    });
    const camBelow = createCamera3D({
      position: { lon: 0, lat: 88, alt: 12_000_000 },
      pitch: -90 * DEG2RAD,
      bearing: 0,
    });
    try {
      const above = buildHarness(camAbove, true);
      above.handlers.onMouseDown({ button: 0, clientX: 640, clientY: 240 } as MouseEvent);
      above.handlers.onMouseMove({ button: 0, clientX: 670, clientY: 240 } as MouseEvent);
      above.handlers.onMouseUp({ button: 0, clientX: 670, clientY: 240 } as MouseEvent);

      const below = buildHarness(camBelow, true);
      below.handlers.onMouseDown({ button: 0, clientX: 640, clientY: 480 } as MouseEvent);
      below.handlers.onMouseMove({ button: 0, clientX: 670, clientY: 480 } as MouseEvent);
      below.handlers.onMouseUp({ button: 0, clientX: 670, clientY: 480 } as MouseEvent);

      const dLonAbove = ((camAbove.getPosition().lon + 540) % 360) - 180;
      const dLonBelow = ((camBelow.getPosition().lon + 540) % 360) - 180;
      expect(dLonAbove).toBeGreaterThan(3);
      expect(dLonBelow).toBeLessThan(-3);
    } finally {
      camAbove.destroy();
      camBelow.destroy();
    }
  });
});
