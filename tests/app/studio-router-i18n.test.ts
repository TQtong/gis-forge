import { describe, expect, it, vi } from 'vitest';
import { STUDIO_EXAMPLES } from '../../src/studio/ExamplesPage.tsx';
import {
  DEFAULT_STUDIO_ROUTE,
  formatStudioHash,
  parseStudioHash,
} from '../../src/studio/router.ts';
import { getStudioMessages } from '../../src/studio/i18n.ts';
import {
  getTelemetrySnapshot,
  publishTelemetry,
  subscribeTelemetry,
} from '../../src/studio/telemetry-store.ts';

describe('Studio router, i18n, and telemetry store', () => {
  it('defaults empty or invalid hashes to the Home portal route', () => {
    expect(parseStudioHash('')).toEqual(DEFAULT_STUDIO_ROUTE);
    expect(parseStudioHash('#')).toEqual(DEFAULT_STUDIO_ROUTE);
    expect(parseStudioHash('#unknown-page?scene=bad&rail=nope')).toEqual(DEFAULT_STUDIO_ROUTE);
  });

  it('round-trips valid workbench and examples hash routes faithfully', () => {
    const wb = parseStudioHash('#workbench?scene=harbor&rail=analysis');
    expect(wb).toEqual({ page: 'workbench', scene: 'harbor', rail: 'analysis' });
    expect(formatStudioHash(wb)).toBe('#workbench?scene=harbor&rail=analysis');

    const ex = parseStudioHash('#examples?example=terrain-gpu');
    expect(ex).toEqual({
      page: 'examples',
      scene: 'huashan',
      rail: 'scenes',
      exampleId: 'terrain-gpu',
    });
    expect(formatStudioHash(ex)).toBe('#examples?example=terrain-gpu');

    expect(formatStudioHash(DEFAULT_STUDIO_ROUTE)).toBe('#home');
  });

  it('provides complete Chinese and English message bundles', () => {
    const zh = getStudioMessages('zh');
    const en = getStudioMessages('en');
    expect(zh.nav.home).toBe('首页');
    expect(zh.nav.workbench).toBe('在线体验');
    expect(en.nav.home).toBe('Home');
    expect(en.nav.workbench).toBe('Live Studio');
    expect(zh.home.headlineLine2.length).toBeGreaterThan(0);
    expect(en.home.headlineLine2.length).toBeGreaterThan(0);
  });

  it('publishes live telemetry snapshots and caps FPS history cleanly', () => {
    const spy = vi.fn();
    const unsub = subscribeTelemetry(spy);
    try {
      for (let i = 1; i <= 35; i++) {
        publishTelemetry({
          sourceName: 'Test MapFull',
          mode: '25d',
          fps: 40 + (i % 20),
          frameTimeMs: 16.5,
          visibleTiles: i,
          memoryMb: 12.4,
          layerCount: 4,
        });
      }
      const snap = getTelemetrySnapshot();
      expect(spy).toHaveBeenCalledTimes(35);
      expect(snap.sourceName).toBe('Test MapFull');
      expect(snap.mode).toBe('25d');
      expect(snap.fpsHistory.length).toBeLessThanOrEqual(30);
      expect(snap.depthMode).toContain('Reversed-Z');
    } finally {
      unsub();
    }
  });

  it('keeps the Examples Lab catalog cleared to 0 cases until new cases are added', () => {
    expect(STUDIO_EXAMPLES).toHaveLength(0);
  });
});
