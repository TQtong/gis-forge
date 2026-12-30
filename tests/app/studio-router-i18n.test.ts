import { describe, expect, it, vi } from 'vitest';
import { STUDIO_EXAMPLES } from '../../src/studio/ExamplesPage.tsx';
import {
  DEFAULT_STUDIO_ROUTE,
  formatStudioHash,
  parseStudioHash,
} from '../../src/studio/router.ts';
import {
  DEFAULT_TERRAIN_URL,
  DEFAULT_WORKBENCH_SCENE,
  getStudioScene,
  STUDIO_SCENES,
} from '../../src/studio/scenes.ts';
import { getStudioMessages } from '../../src/studio/i18n.ts';
import { GITHUB_REPO_URL } from '../../src/studio/StudioShell.tsx';
import { formatWebGPUInitError } from '../../src/studio/WorkbenchPage.tsx';
import {
  getTelemetrySnapshot,
  publishTelemetry,
  subscribeTelemetry,
} from '../../src/studio/telemetry-store.ts';
import { WORKBENCH_BOOKMARKS } from '../../src/studio/WorkbenchLeftDrawer.tsx';

describe('Studio router, i18n, and telemetry store', () => {
  it('defaults empty or invalid hashes to the Home portal route', () => {
    expect(parseStudioHash('')).toEqual(DEFAULT_STUDIO_ROUTE);
    expect(parseStudioHash('#')).toEqual(DEFAULT_STUDIO_ROUTE);
    expect(parseStudioHash('#unknown-page?scene=bad&rail=nope')).toEqual(DEFAULT_STUDIO_ROUTE);
  });

  it('round-trips valid workbench and examples hash routes faithfully and falls back removed scenes', () => {
    const wb = parseStudioHash('#workbench?rail=analysis');
    expect(wb).toEqual({ page: 'workbench', scene: 'default', rail: 'analysis' });
    expect(formatStudioHash(wb)).toBe('#workbench?rail=analysis');

    // Removed legacy preset scene IDs must gracefully fall back to default workbench scene
    const stale = parseStudioHash('#workbench?scene=harbor&rail=layers');
    expect(stale).toEqual({ page: 'workbench', scene: 'default', rail: 'layers' });
    expect(formatStudioHash(stale)).toBe('#workbench?rail=layers');

    const ex = parseStudioHash('#examples?example=terrain-gpu');
    expect(ex).toEqual({
      page: 'examples',
      scene: 'default',
      rail: 'scenes',
      exampleId: 'terrain-gpu',
    });
    expect(formatStudioHash(ex)).toBe('#examples?example=terrain-gpu');

    const apiDeep = parseStudioHash('#api?pkg=preset-full&symbol=MapFull&member=setMode');
    expect(apiDeep).toEqual({
      page: 'api',
      scene: 'default',
      rail: 'scenes',
      apiPkg: 'preset-full',
      apiSymbol: 'MapFull',
      apiMember: 'setMode',
    });
    expect(formatStudioHash(apiDeep)).toBe('#api?pkg=preset-full&symbol=MapFull&member=setMode');

    // Legacy #docs bookmark redirects cleanly to #api
    expect(parseStudioHash('#docs').page).toBe('api');

    expect(formatStudioHash(DEFAULT_STUDIO_ROUTE)).toBe('#home');
  });

  it('provides complete Chinese and English message bundles', () => {
    const zh = getStudioMessages('zh');
    const en = getStudioMessages('en');
    expect(zh.nav.home).toBe('首页');
    expect(zh.nav.workbench).toBe('在线体验');
    expect(zh.nav.api).toBe('API 文档');
    expect(zh.nav.github).toBe('GitHub');
    expect(zh.nav.githubAria).toContain('GitHub');
    expect(en.nav.home).toBe('Home');
    expect(en.nav.workbench).toBe('Live Studio');
    expect(en.nav.api).toBe('API Docs');
    expect(en.nav.github).toBe('GitHub');
    expect(en.nav.githubAria).toContain('GitHub');
    expect(GITHUB_REPO_URL).toBe('https://github.com/TQtong/gis-forge');
    expect(zh.home.headlineLine2.length).toBeGreaterThan(0);
    expect(en.home.headlineLine2.length).toBeGreaterThan(0);
  });

  it('formats WebGPU bootstrap diagnostics with stage, error code, and nested cause', () => {
    const wrapped = Object.assign(new Error('WebGPU 初始化失败（阶段: device，错误码: OperationError，GPU busy）'), {
      code: 'RESOURCE_CREATE_FAILED',
      context: { stage: 'device' },
      cause: new Error('GPU busy'),
    });
    const formattedZh = formatWebGPUInitError(wrapped, 'zh');
    expect(formattedZh).toContain('阶段: device');
    expect(formattedZh).toContain('GPU busy');
    expect(formattedZh).toContain('RESOURCE_CREATE_FAILED');

    const bare = Object.assign(new Error('Device lost'), {
      code: 'GPU_DEVICE_LOST',
      context: { stage: 'layers' },
      cause: new Error('Driver reset'),
    });
    const formattedEn = formatWebGPUInitError(bare, 'en');
    expect(formattedEn).toContain('stage: layers');
    expect(formattedEn).toContain('code: GPU_DEVICE_LOST');
    expect(formattedEn).toContain('Driver reset');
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

  it('keeps both Examples Lab and Workbench preset cases cleared to 0 while enabling default 3D terrain on base canvas', () => {
    expect(STUDIO_EXAMPLES).toHaveLength(0);
    expect(STUDIO_SCENES).toHaveLength(0);
    expect(WORKBENCH_BOOKMARKS).toHaveLength(0);
    expect(DEFAULT_WORKBENCH_SCENE.hasTerrain).toBe(true);
    expect(DEFAULT_TERRAIN_URL).toContain('/terrain/NhBLlMx3/');
    expect(getStudioScene('huashan')).toEqual(DEFAULT_WORKBENCH_SCENE);
    expect(getStudioScene()).toEqual(DEFAULT_WORKBENCH_SCENE);
  });
});
