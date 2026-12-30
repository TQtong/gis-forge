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
import { formatWebGPUInitError, localizeBasemapNotice } from '../../src/studio/WorkbenchPage.tsx';
import {
  formatTelemetryAdapterLabel,
  formatTelemetrySourceName,
  getTelemetrySnapshot,
  publishTelemetry,
  subscribeTelemetry,
} from '../../src/studio/telemetry-store.ts';
import { GLOBE_PRESETS } from '../../src/components/layout/effects-presets.ts';
import { ANALYSIS_CATALOG } from '../../src/studio/analysis-catalog.ts';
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

    // Registered service-terrain-switch scene round-trips cleanly with its layers rail
    const svcScene = parseStudioHash('#workbench?scene=service-terrain-switch&rail=layers');
    expect(svcScene).toEqual({
      page: 'workbench',
      scene: 'service-terrain-switch',
      rail: 'layers',
    });
    expect(formatStudioHash(svcScene)).toBe('#workbench?scene=service-terrain-switch&rail=layers');

    // Removed legacy preset scene IDs must gracefully fall back to default workbench scene
    const stale = parseStudioHash('#workbench?scene=harbor&rail=layers');
    expect(stale).toEqual({ page: 'workbench', scene: 'default', rail: 'layers' });
    expect(formatStudioHash(stale)).toBe('#workbench?rail=layers');

    const ex = parseStudioHash('#examples?example=service-terrain-switch');
    expect(ex).toEqual({
      page: 'examples',
      scene: 'default',
      rail: 'scenes',
      exampleId: 'service-terrain-switch',
    });
    expect(formatStudioHash(ex)).toBe('#examples?example=service-terrain-switch');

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

    // Every English UI message except the language-switch button ("中文") must contain zero CJK characters
    const cjk = /[\u4e00-\u9fff]/;
    for (const [section, group] of Object.entries(en)) {
      for (const [key, val] of Object.entries(group as Record<string, string>)) {
        if (section === 'nav' && key === 'switchLocale') continue;
        expect(cjk.test(val), `Unexpected CJK in en.${section}.${key}: ${val}`).toBe(false);
      }
    }

    // All Globe3D presets and analysis units must provide CJK-free English labels
    for (const preset of GLOBE_PRESETS) {
      expect(preset.labelEn.length).toBeGreaterThan(0);
      expect(cjk.test(preset.labelEn), `Unexpected CJK in preset ${preset.id}`).toBe(false);
    }
    for (const spec of ANALYSIS_CATALOG) {
      const unitEn = spec.paramUnitEn ?? spec.paramUnit;
      expect(cjk.test(unitEn), `Unexpected CJK in analysis unit for ${spec.id}: ${unitEn}`).toBe(false);
      expect(cjk.test(spec.nameEn)).toBe(false);
      expect(cjk.test(spec.descEn)).toBe(false);
      expect(cjk.test(spec.paramLabelEn)).toBe(false);
    }

    // Imagery notices and telemetry labels must localize cleanly to English
    expect(localizeBasemapNotice('正在加载在线影像', 'en')).toBe('Loading online imagery');
    expect(localizeBasemapNotice('当前离线', 'en')).toBe('Offline');
    expect(localizeBasemapNotice('部分影像加载失败，正在重试', 'en')).toBe('Some imagery tiles failed, retrying');
    expect(localizeBasemapNotice('正在加载在线影像', 'zh')).toBe('正在加载在线影像');

    publishTelemetry({
      sourceName: '在线工作台 · 在线工作台',
      sourceNameEn: 'Studio Workbench · Live Workbench',
      adapterLabel: '检测中…',
      adapterLabelEn: 'Detecting…',
    });
    const snap = getTelemetrySnapshot();
    expect(cjk.test(formatTelemetrySourceName(snap, 'en'))).toBe(false);
    expect(cjk.test(formatTelemetryAdapterLabel(snap, 'en'))).toBe(false);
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

  it('registers the foundational service-terrain-switch case across Examples, Workbench scenes, and bookmarks with CJK-free English metadata', () => {
    const cjk = /[\u4e00-\u9fff]/;

    expect(STUDIO_EXAMPLES.some((item) => item.id === 'service-terrain-switch')).toBe(true);
    const ex = STUDIO_EXAMPLES.find((item) => item.id === 'service-terrain-switch')!;
    expect(cjk.test(ex.titleEn)).toBe(false);
    expect(cjk.test(ex.descEn)).toBe(false);
    expect(cjk.test(ex.getInitialCode?.('en') ?? '')).toBe(false);

    expect(STUDIO_SCENES.some((scene) => scene.id === 'service-terrain-switch')).toBe(true);
    for (const scene of STUDIO_SCENES) {
      expect(cjk.test(scene.nameEn)).toBe(false);
      expect(cjk.test(scene.descEn)).toBe(false);
      expect(cjk.test(scene.tag)).toBe(false);
    }

    expect(WORKBENCH_BOOKMARKS.length).toBe(4);
    for (const bm of WORKBENCH_BOOKMARKS) {
      expect(bm.sceneId).toBe('service-terrain-switch');
      expect(cjk.test(bm.labelEn)).toBe(false);
    }

    expect(DEFAULT_WORKBENCH_SCENE.hasTerrain).toBe(true);
    expect(DEFAULT_TERRAIN_URL).toContain('/terrain/NhBLlMx3/');
    expect(getStudioScene('service-terrain-switch').id).toBe('service-terrain-switch');
    expect(getStudioScene('huashan')).toEqual(DEFAULT_WORKBENCH_SCENE);
    expect(getStudioScene()).toEqual(DEFAULT_WORKBENCH_SCENE);
  });
});
