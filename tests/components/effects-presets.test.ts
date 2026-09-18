import { describe, expect, it } from 'vitest';

import { resolveGlobePresetEffects } from '../../src/components/layout/effects-presets.ts';

describe('globe preset effect resolution', () => {
  it('resets the full target while preserving the requested quality', () => {
    const resolved = resolveGlobePresetEffects('high', { clouds: { enabled: false }, postprocessing: { exposureEV: 1 } });

    expect(resolved.quality).toBe('high');
    expect(resolved.clouds.enabled).toBe(false);
    expect(resolved.postprocessing.exposureEV).toBe(1);
    expect(resolved.atmosphere.enabled).toBe(true);
    expect(resolved.postprocessing.toneMapping).toBe('aces');
    expect(Object.isFrozen(resolved)).toBe(true);
    expect(Object.isFrozen(resolved.clouds)).toBe(true);
  });

  it('returns the documented default target for the reset action', () => {
    const resolved = resolveGlobePresetEffects('medium', {});

    expect(resolved.enabled).toBe(true);
    expect(resolved.quality).toBe('medium');
    expect(resolved.clouds.coverage).toBe(0.4);
    expect(resolved.clouds.layers).toHaveLength(3);
    expect(resolved.fog.enabled).toBe(false);
  });

  it('keeps the building-shadow camera at the documented oblique near-ground view', async () => {
    const { GLOBE_PRESETS } = await import('../../src/components/layout/effects-presets.ts');
    const preset = GLOBE_PRESETS.find((item) => item.id === 'building-shadow');

    expect(preset?.camera).toEqual({ alt: 1_500, bearing: 30, pitch: -30 });
  });
});
