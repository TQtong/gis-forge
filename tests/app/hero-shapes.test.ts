/**
 * @file 首屏 10 种三维粒子形态、10 套光子光谱与洗牌袋随机轮播单元测试。
 */

import { describe, expect, it } from 'vitest';
import {
  AMBIENT_STAR_COUNT,
  HERO_PALETTES,
  HERO_SHAPES,
  SCULPTURE_PARTICLE_COUNT,
  buildAmbientStarBuffer,
  buildHeroShapeBuffer,
  buildParticleSeedBuffer,
  createShuffleBag,
} from '../../src/studio/home/hero-shapes.ts';

describe('hero-shapes procedural generators', () => {
  it('defines 10 unique 3D shapes and 10 unique photonic palettes', () => {
    expect(HERO_SHAPES).toHaveLength(10);
    expect(HERO_PALETTES).toHaveLength(10);
    expect(new Set(HERO_SHAPES.map((s) => s.id)).size).toBe(10);
    expect(new Set(HERO_PALETTES.map((p) => p.id)).size).toBe(10);
  });

  it('generates finite, bounded 3D coordinates and weights for all 10 shapes', () => {
    for (const shape of HERO_SHAPES) {
      const buf = buildHeroShapeBuffer(shape.id);
      expect(buf.length).toBe(SCULPTURE_PARTICLE_COUNT * 4);
      let minX = Infinity;
      let maxX = -Infinity;
      let nonFinite = 0;
      let badWeight = 0;
      for (let i = 0; i < buf.length; i += 4) {
        const x = buf[i]!;
        const y = buf[i + 1]!;
        const z = buf[i + 2]!;
        const w = buf[i + 3]!;
        if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z) || !Number.isFinite(w)) {
          nonFinite++;
        }
        if (w < 0 || w > 1) {
          badWeight++;
        }
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
      }
      expect(nonFinite).toBe(0);
      expect(badWeight).toBe(0);
      // 每种形态均具备明显三维空间跨度
      expect(maxX - minX).toBeGreaterThan(0.8);
    }
  });

  it('populates full-width ambient starfield covering both left and right halves', () => {
    const stars = buildAmbientStarBuffer();
    const seeds = buildParticleSeedBuffer();
    expect(stars.length).toBe(AMBIENT_STAR_COUNT * 4);
    expect(seeds.length).toBe(SCULPTURE_PARTICLE_COUNT * 4);

    let leftHalfCount = 0;
    let rightHalfCount = 0;
    for (let i = 0; i < stars.length; i += 4) {
      const x = stars[i]!;
      if (x < -0.2) leftHalfCount++;
      if (x > 0.2) rightHalfCount++;
    }
    expect(leftHalfCount).toBeGreaterThan(300);
    expect(rightHalfCount).toBeGreaterThan(300);
  });

  it('cycles randomly via shuffle bag without consecutive repeats', () => {
    const next = createShuffleBag(10, 0);
    let prev = 0;
    const seen = new Set<number>();
    for (let step = 0; step < 30; step++) {
      const picked = next();
      expect(picked).toBeGreaterThanOrEqual(0);
      expect(picked).toBeLessThan(10);
      expect(picked).not.toBe(prev);
      seen.add(picked);
      prev = picked;
    }
    expect(seen.size).toBe(10);
  });
});
