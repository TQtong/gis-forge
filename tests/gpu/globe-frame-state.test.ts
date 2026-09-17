import { describe, expect, it } from 'vitest';
import { GlobeFrameState, type GlobeEffectsAttachments } from '../../src/packages/gpu/src/l2/globe-frame-state.ts';
import { createGlobeCelestialState, updateGlobeCelestialState } from '../../src/packages/core/src/geo/celestial.ts';
import * as mat4d from '../../src/packages/core/src/math/mat4d.ts';
import type { GlobeEffectsFrameInput } from '../../src/packages/core/src/types/globe-effects-frame.ts';
import type { CameraState, Viewport } from '../../src/packages/core/src/types/viewport.ts';

/** CPU lifecycle tests use opaque view identities; native tests verify the actual GPU attachments. */
function fixture() {
  const state = new GlobeFrameState(), uniform = new Float32Array(48), origin = new Float64Array([6378137.125, 2.25, 1000]);
  const projection = mat4d.create(), inverse = mat4d.create();
  mat4d.perspectiveReversedZ(projection, Math.PI / 3, 2, 1, 10000); mat4d.invert(inverse, projection);
  const celestial = createGlobeCelestialState(Date.UTC(2026, 5, 21, 4), origin);
  const camera = { center: [0, 0], zoom: 1, bearing: 0, pitch: 0, roll: 0, altitude: 1000, fov: Math.PI / 3,
    viewMatrix: new Float32Array(16), projectionMatrix: new Float32Array(projection), vpMatrix: new Float32Array(projection),
    inverseVPMatrix: new Float32Array(inverse), position: new Float32Array(origin) } as CameraState;
  let viewport: Viewport = { width: 200, height: 100, physicalWidth: 400, physicalHeight: 200, pixelRatio: 2 };
  const attachments: GlobeEffectsAttachments = { color: {} as GPUTextureView, depth: {} as GPUTextureView,
    normal: {} as GPUTextureView, velocity: {} as GPUTextureView,
    colorFormat: 'rgba16float', depthFormat: 'depth32float', normalFormat: 'rgba16float', velocityFormat: 'rg16float',
    atmosphereLuts: null };
  const input = { deltaTimeSeconds: 0.016, simulationTimeMs: celestial.simulationTimeMs, clockMultiplier: 0,
    sceneVersion: 0, projectionMatrix: projection, inverseVPMatrix: inverse, nearPlane: 1, farPlane: 10000,
    jitter: new Float64Array(2), celestial } satisfies GlobeEffectsFrameInput;
  const prepare = (index: number) => {
    state.prepare(camera, viewport, index, input, attachments);
    state.writeMotion(uniform, projection, origin, viewport.physicalWidth, viewport.physicalHeight);
    return state.borrow(attachments.color)!;
  };
  return { state, uniform, origin, projection, inverse, celestial, camera, input, attachments, prepare,
    setViewport(value: Viewport) { viewport = value; } };
}

describe('submission-owned Globe effects frames', () => {
  it('shares real formats, matrices, precision and invalid first-frame motion without allocating another envelope', () => {
    const f = fixture(), first = f.prepare(0);
    expect(first.historyValid).toBe(false); expect(first.previousVPMatrix).toBe(first.vpMatrix);
    expect(first.previousNearPlane).toBe(1); expect(f.uniform[43]).toBe(0);
    expect(first.colorFormat).toBe('rgba16float'); expect(first.velocityFormat).toBe('rg16float');
    expect(first.atmosphereLuts).toBeNull();
    expect(first.width).toBe(400); expect(first.height).toBe(200);
    expect(first.surfaceVersion).toBe(1); expect(first.camera).toBe(f.camera);
    for (let i = 0; i < 3; i++) expect(first.cameraOriginHigh[i]! + first.cameraOriginLow[i]!).toBe(f.origin[i]);
    f.state.commit(); const second = f.prepare(1);
    expect(second).toBe(first); expect(second.historyValid).toBe(true); expect(f.uniform[43]).toBe(1);
    expect(second.historyInvalidation).toBeNull(); expect(Array.from(second.originDelta)).toEqual([0, 0, 0]);
  });

  it('previous projection, clipping, jitter and origin belong to the last successful submission', () => {
    const f = fixture(); f.input.jitter.set([0.25, -0.125]); const first = f.prepare(0);
    const previousVP = Array.from(first.vpMatrix), previousInverse = Array.from(first.inverseVPMatrix);
    f.state.commit();
    f.origin[0]! += 0.125; f.origin[2]! += 3;
    updateGlobeCelestialState(f.celestial, f.input.simulationTimeMs, f.origin);
    f.input.nearPlane = 2; f.input.farPlane = 20000; f.input.jitter.set([-0.25, 0.125]);
    mat4d.perspectiveReversedZ(f.projection, Math.PI / 4, 2, 2, 20000); mat4d.invert(f.inverse, f.projection);
    const next = f.prepare(1);
    expect(next.historyValid).toBe(true); expect(Array.from(next.previousVPMatrix)).toEqual(previousVP);
    expect(Array.from(next.previousInverseVPMatrix)).toEqual(previousInverse);
    expect(next.previousNearPlane).toBe(1); expect(next.previousFarPlane).toBe(10000);
    expect(Array.from(next.previousJitter)).toEqual([0.25, -0.125]);
    expect(Array.from(next.originDelta)).toEqual([0.125, 0, 3]);
    expect(Array.from(f.uniform.slice(40, 44))).toEqual([0.125, 0, 3, 1]);
    f.state.invalidate('failure'); expect(() => f.state.commit()).toThrow();
    const retry = f.prepare(1); expect(retry.historyValid).toBe(false);
    expect(retry.previousVPMatrix).toBe(retry.vpMatrix); expect(f.uniform[43]).toBe(0);
  });

  it('invalidates for late scene publication and CSS/DPR changes even at the same attachment dimensions', () => {
    const f = fixture(); const first = f.prepare(0), scene = first.sceneVersion; f.state.commit();
    f.input.sceneVersion++; const changed = f.prepare(1);
    expect(changed.historyValid).toBe(false); expect(changed.cameraCut).toBe(false);
    expect(changed.historyInvalidation).toBe('scene'); expect(changed.sceneVersion).toBeGreaterThan(scene);
    f.state.commit();
    f.setViewport({ width: 400, height: 200, physicalWidth: 400, physicalHeight: 200, pixelRatio: 1 });
    const resized = f.prepare(2); expect(resized.historyValid).toBe(false); expect(resized.surfaceVersion).toBe(2);
    expect(resized.historyInvalidation).toBe('surface'); expect(resized.cameraCut).toBe(false);
  });

  it('keeps explicit camera cuts distinct from date jumps and resumes with the same input envelope', () => {
    const f = fixture(); f.prepare(0); f.state.commit(); f.state.invalidate('camera-cut');
    const cut = f.prepare(1); expect(cut.cameraCut).toBe(true); expect(cut.historyValid).toBe(false);
    f.state.commit(); f.state.invalidate('time-jump'); f.input.simulationTimeMs += 86400000;
    updateGlobeCelestialState(f.celestial, f.input.simulationTimeMs, f.origin);
    const date = f.prepare(2); expect(date.cameraCut).toBe(false); expect(date.historyInvalidation).toBe('time-jump');
    f.state.commit(); const resumed = f.prepare(3); expect(resumed.historyValid).toBe(true);
    expect(resumed.celestial.simulationTimeMs).toBe(resumed.simulationTimeMs);
  });

  it('routes borrowed color per pass and rejects invalidation during a callback before history advances', () => {
    const f = fixture(); const first = f.prepare(0), other = {} as GPUTextureView;
    expect(f.state.borrow(other)).toBe(first); expect(first.color).toBe(other);
    f.state.invalidate('scene'); expect(() => f.state.assertPrepared()).toThrow();
    expect(() => f.state.commit()).toThrow(); expect(f.prepare(0).historyValid).toBe(false);
  });

  it('refuses stale celestial inputs, invalid matrices and observer mismatches without submitting partial state', () => {
    const f = fixture(); f.prepare(0); f.state.commit(); f.input.simulationTimeMs++;
    expect(() => f.prepare(1)).toThrow('time'); expect(() => f.state.commit()).toThrow();
    f.input.simulationTimeMs--; f.projection[0] = NaN;
    expect(() => f.prepare(1)).toThrow('Non-finite'); f.projection[0] = 1;
    f.origin[0]! += 1; expect(() => f.prepare(1)).toThrow('observer');
    updateGlobeCelestialState(f.celestial, f.input.simulationTimeMs, f.origin);
    expect(f.prepare(1).historyValid).toBe(false);
  });

  it('keeps legacy four-argument hosts usable and does not fabricate missing complete history', () => {
    const f = fixture(); f.state.writeMotion(f.uniform, f.projection, f.origin, 400, 200);
    expect(f.state.borrow(f.attachments.color)).toBeUndefined(); f.state.commit();
    f.state.writeMotion(f.uniform, f.projection, f.origin, 400, 200); expect(f.uniform[43]).toBe(1); f.state.commit();
    expect(f.prepare(2).historyValid).toBe(false); f.state.commit(); expect(f.prepare(3).historyValid).toBe(true);
    f.state.commit(); f.state.writeMotion(f.uniform, f.projection, f.origin, 400, 200); f.state.commit();
    const restored = f.prepare(5); expect(restored.historyValid).toBe(false); expect(restored.historyInvalidation).toBe('first-frame');
  });

  it('requires submitted metadata to match the prepared frame before a graph can encode it', () => {
    const f = fixture(); f.prepare(0);
    expect(() => f.state.assertPrepared(f.camera, undefined, 1)).toThrow('metadata');
    f.prepare(0);
    expect(() => f.state.assertPrepared(f.camera, { width: 1, height: 1, physicalWidth: 1, physicalHeight: 1, pixelRatio: 1 }, 0)).toThrow('metadata');
    expect(() => f.state.commit()).toThrow();
  });
});
