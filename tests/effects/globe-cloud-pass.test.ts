import { describe, expect, it } from 'vitest';
import { cloudLayerToKm, getCloudQualityBudget } from '../../src/packages/extensions/src/globe-cloud-pass.ts';

describe('Globe cloud pass CPU contract', () => {
  it('keeps quality budgets monotonic and bounded', () => {
    expect(getCloudQualityBudget('low')).toEqual({ samples: 24, lightSamples: 2 });
    expect(getCloudQualityBudget('medium')).toEqual({ samples: 48, lightSamples: 4 });
    expect(getCloudQualityBudget('high')).toEqual({ samples: 96, lightSamples: 8 });
  });

  it('packs SI layer dimensions into the kilometre ABI', () => {
    expect(cloudLayerToKm({ id: 'mid', channel: 'r', altitude: 1500, height: 2500, densityScale: 0.7, coverageScale: 0.9 }))
      .toEqual([1.5, 2.5, 0.7, 0.9]);
  });
});
