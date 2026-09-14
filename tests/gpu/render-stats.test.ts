import { describe, expect, it } from 'vitest';
import { createRenderStats } from '../../src/packages/gpu/src/l2/render-stats.ts';
import type { BufferPool } from '../../src/packages/gpu/src/l1/buffer-pool.ts';
import type { PerformanceSample } from '../../src/packages/core/src/types/performance.ts';

/** CPU-only fixture; any accidental GPU allocation fails rather than pretending to render. */
function fixture() {
  const device = { features: new Set(), lost: new Promise(() => undefined) } as unknown as GPUDevice;
  const pool = { acquire: () => { throw new Error('Unexpected GPU allocation'); }, destroy: () => undefined } as unknown as BufferPool;
  return createRenderStats(device, { supportsTimestampQuery: false }, { bufferPool: pool });
}

describe('render statistics publication', () => {
  it('copies submitted measurements into the same envelope and clears unmeasured stale values', () => {
    const stats = fixture(), out: PerformanceSample = { frameDurationMs: 99, drawCallCount: 99, triangleCount: 99,
      gpuDurationMs: 99, cpuDurationMs: 99, tileLoadCount: 99 };
    expect(stats.readPerformanceSample(out)).toBe(false);
    stats.beginFrame(3); stats.recordDrawCall(7, 1);
    stats.setSceneCounts({ tileLoadsInFlight: 100, visibleTileCount: 0, visibleLabelCount: 0, visibleFeatureCount: 0 });
    stats.endFrame(); expect(stats.readPerformanceSample(out)).toBe(true);
    expect(out).toMatchObject({ frameIndex: 3, drawCallCount: 1, triangleCount: 7, gpuTimingStatus: 'unavailable' });
    expect(out.gpuDurationMs).toBeUndefined(); expect(out.cpuDurationMs).toBeUndefined(); expect(out.tileLoadCount).toBeUndefined();
    stats.beginFrame(4); stats.recordDrawCall(999, 1); stats.discardFrame();
    stats.readPerformanceSample(out); expect(out.frameIndex).toBe(3); expect(out.triangleCount).toBe(7); stats.destroy();
  });
  it('publishes independent frozen snapshots and explicit unavailable GPU timing', async () => {
    const stats = fixture();
    expect(stats.currentFrame.frameIndex).toBe(-1);
    expect(stats.currentFrame.gpuDurationMs).toBeUndefined();
    expect(stats.fps).toBe(0);
    stats.beginFrame(7); stats.beginPass('geometry');
    stats.recordDrawCall(10, 2); stats.recordDrawCall(4, 1); stats.recordPass();
    stats.recordUpload('texture', 32); stats.recordUpload('buffer', 16);
    stats.setSceneCounts({ tileLoadsInFlight: 3, visibleTileCount: 4, visibleLabelCount: 5, visibleFeatureCount: 6 });
    stats.endPass(); stats.endFrame();
    const first = stats.currentFrame;
    expect(first).toMatchObject({ frameIndex: 7, drawCallCount: 2, triangleCount: 14, instanceCount: 3,
      passCount: 1, textureUploadBytes: 32, bufferUploadBytes: 16, visibleTileCount: 4, gpuTimingStatus: 'unavailable' });
    expect(Object.isFrozen(first)).toBe(true);
    expect(Object.isFrozen(first.passes)).toBe(true);
    expect(Object.isFrozen(first.passes[0])).toBe(true);
    expect(await stats.resolveGPUTimers()).toEqual({});
    stats.beginFrame(8); stats.recordDrawCall(3, 1); stats.endFrame();
    expect(first.drawCallCount).toBe(2);
    expect(stats.drawCallCount).toBe(1);
    expect(stats.getHistory(2).map(frame => frame.frameIndex)).toEqual([7, 8]);
    stats.destroy(); stats.destroy();
  });

  it('keeps the complete bounded history unchanged when an attempt is discarded', () => {
    const stats = fixture();
    for (let frame = 0; frame < 130; frame++) {
      stats.beginFrame(frame); stats.recordDrawCall(frame, 1); stats.endFrame();
    }
    const before = stats.getHistory(1000);
    expect(before.length).toBe(120);
    expect(before[0].frameIndex).toBe(10);
    stats.beginFrame(130); stats.recordDrawCall(999, 999); stats.discardFrame();
    expect(stats.getHistory(1000)).toEqual(before);
    expect(stats.currentFrame.frameIndex).toBe(129);
    stats.beginFrame(130); stats.recordDrawCall(3, 1); stats.endFrame();
    expect(stats.getHistory(120)[0].frameIndex).toBe(11);
    expect(stats.currentFrame.triangleCount).toBe(3);
    stats.destroy();
  });

  it('rejects invalid lifecycle operations without corrupting a live frame', () => {
    const stats = fixture();
    expect(() => stats.beginFrame(-1)).toThrow();
    expect(() => stats.beginFrame(NaN)).toThrow();
    stats.beginFrame(0);
    expect(() => stats.beginFrame(1)).toThrow();
    stats.beginPass('first');
    expect(() => stats.beginPass('second')).toThrow();
    stats.endPass(); stats.endFrame();
    expect(stats.currentFrame.passes.map(pass => pass.id)).toEqual(['first']);
    stats.destroy();
    expect(() => stats.beginFrame(1)).toThrow(/destroyed/);
  });

  it('normalizes legacy invalid counters without corrupting timing or history', () => {
    const stats = fixture();
    stats.beginFrame(0);
    stats.recordDrawCall(NaN, Infinity);
    stats.recordUpload('texture', -1); stats.recordUpload('buffer', Infinity);
    stats.endFrame();
    expect(stats.currentFrame).toMatchObject({ drawCallCount: 1, triangleCount: 0, instanceCount: 0,
      textureUploadBytes: 0, bufferUploadBytes: 0, gpuTimingStatus: 'unavailable' });
    expect(stats.getHistory(NaN)).toEqual([]);
    stats.destroy();
  });
});
