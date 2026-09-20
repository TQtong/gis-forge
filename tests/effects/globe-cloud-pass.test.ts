import { describe, expect, it } from 'vitest';
import { createDefaultGlobeEffectsOptions } from '../../src/packages/scene/src/globe-effects-state.ts';
import { cloudLayerToKm, cloudLayerToUniformRows, createGlobeCloudPass, getCloudQualityBudget } from '../../src/packages/extensions/src/globe-cloud-pass.ts';
import type { CloudLayerOptions } from '../../src/packages/core/src/types/globe-effects.ts';

const layer: CloudLayerOptions = { id: 'mid', channel: 'g', altitude: 1500, height: 2500, densityScale: 0.7, coverageScale: 0.9,
  shapeAmount: 0.8, shapeDetailAmount: 0.25, weatherExponent: 1.2, shapeAlteringBias: 0.45, coverageFilterWidth: 0.55,
  densityProfile: { expTerm: 0.1, exponent: -0.2, linearTerm: 0.6, constantTerm: 0.2 } };

describe('Globe cloud pass CPU contract', () => {
  it('keeps quality budgets monotonic and bounded', () => {
    expect(getCloudQualityBudget('low')).toEqual({ samples: 48, lightSamples: 4 });
    expect(getCloudQualityBudget('medium')).toEqual({ samples: 96, lightSamples: 8 });
    expect(getCloudQualityBudget('high')).toEqual({ samples: 192, lightSamples: 16 });
  });

  it('packs SI layer dimensions into the kilometre ABI', () => {
    expect(cloudLayerToKm(layer)).toEqual([1.5, 2.5, 0.7, 0.9]);
  });

  it('packs reference layer controls and weather channel into GPU uniform rows', () => {
    expect(cloudLayerToUniformRows(layer)).toEqual({
      layer: [1.5, 2.5, 0.7, 0.9],
      shape: [0.8, 0.25, 1.2, 0.45],
      profile: [0.1, -0.2, 0.6, 0.2],
      weather: [0.55, 1, 0, 0],
    });
  });

  it('declares independent half-resolution cloud history and Beer-shadow intermediates', () => {
    const pass = createGlobeCloudPass(() => createDefaultGlobeEffectsOptions());
    expect(pass.historyTextures).toEqual([
      { name: 'color', format: 'rgba16float', scale: 0.5 },
      { name: 'transmission', format: 'r16float', scale: 0.5 },
      { name: 'distance', format: 'r16float', scale: 0.5 },
    ]);
    expect(pass.intermediateTextures).toEqual([
      { name: 'primaryColor', format: 'rgba16float', scale: 0.5 },
      { name: 'primaryTransmission', format: 'r16float', scale: 0.5 },
      { name: 'primaryDistance', format: 'r16float', scale: 0.5 },
      { name: 'shadow0', format: 'r16float', scale: 0.5 },
      { name: 'shadow1', format: 'r16float', scale: 0.5 },
      { name: 'shadow2', format: 'r16float', scale: 0.5 },
    ]);
    pass.destroy();
  });
});
