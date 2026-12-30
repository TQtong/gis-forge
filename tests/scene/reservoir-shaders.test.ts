import { describe, expect, it } from 'vitest';
import {
  createShaderAssembler,
  createUniformLayoutBuilder,
} from '../../src/packages/gpu/src/index.ts';
import {
  DAM_OBJECT_UNIFORM_BYTES,
  HYDRO_ENV_UNIFORM_BYTES,
  SITE_FRAME_UNIFORM_BYTES,
} from '../../src/packages/scene/src/reservoir/shaders/site-projection.ts';
import {
  registerCanyonAndDamShaders,
  VARIANT_CANYON_TERRAIN,
  VARIANT_DAM_STRUCTURE,
} from '../../src/packages/scene/src/reservoir/shaders/canyon-dam-shaders.ts';
import {
  registerWaterAndDischargeShaders,
  VARIANT_SPILLWAY_JET,
  VARIANT_WATER_SURFACE,
} from '../../src/packages/scene/src/reservoir/shaders/water-discharge-shaders.ts';
import {
  PARTICLE_STRIDE_BYTES,
  registerRainAndParticleShaders,
  VARIANT_DISCHARGE_COMPUTE,
  VARIANT_DISCHARGE_PARTICLES,
  VARIANT_RAIN_COMPUTE,
  VARIANT_RAIN_STREAKS,
  VARIANT_STORM_CLOUDS,
} from '../../src/packages/scene/src/reservoir/shaders/rain-particle-shaders.ts';

describe('Modular reservoir & dam WGSL shaders via ShaderAssembler', () => {
  it('enforces strict 16-byte uniform and particle storage alignments', () => {
    expect(SITE_FRAME_UNIFORM_BYTES % 16).toBe(0);
    expect(SITE_FRAME_UNIFORM_BYTES).toBe(256);
    expect(HYDRO_ENV_UNIFORM_BYTES % 16).toBe(0);
    expect(HYDRO_ENV_UNIFORM_BYTES).toBe(144);
    expect(DAM_OBJECT_UNIFORM_BYTES % 16).toBe(0);
    expect(DAM_OBJECT_UNIFORM_BYTES).toBe(80);
    expect(PARTICLE_STRIDE_BYTES % 16).toBe(0);
    expect(PARTICLE_STRIDE_BYTES).toBe(32);
  });

  it('assembles all 7 render variants and 2 compute variants cleanly with zero unresolved placeholders', () => {
    const assembler = createShaderAssembler(createUniformLayoutBuilder());
    // 校验注册函数的幂等性（二次调用不报错）
    registerCanyonAndDamShaders(assembler);
    registerWaterAndDischargeShaders(assembler);
    registerRainAndParticleShaders(assembler);
    registerCanyonAndDamShaders(assembler);
    registerWaterAndDischargeShaders(assembler);
    registerRainAndParticleShaders(assembler);

    const renderVariants = [
      VARIANT_CANYON_TERRAIN,
      VARIANT_DAM_STRUCTURE,
      VARIANT_WATER_SURFACE,
      VARIANT_SPILLWAY_JET,
      VARIANT_RAIN_STREAKS,
      VARIANT_DISCHARGE_PARTICLES,
      VARIANT_STORM_CLOUDS,
    ];

    for (const variant of renderVariants) {
      const assembled = assembler.assemble({
        ...variant,
        features: [...variant.features],
      });
      expect(assembled.vertexCode).not.toMatch(/\{\{[A-Z_]+\}\}/);
      expect(assembled.fragmentCode).not.toMatch(/\{\{[A-Z_]+\}\}/);
      expect(assembled.vertexCode).toContain('fn projectPosition(');
      expect(assembled.vertexCode).toContain('fn vs_main(');
      expect(assembled.fragmentCode).toContain('fn fs_main(');
      expect(assembled.fragmentCode).toContain('@location(0) color: vec4f');
      expect(assembled.fragmentCode).toContain('@location(1) identity: vec4f');
      // 不允许对 let 数组做动态下标索引（严格 WGSL 规范）
      expect(assembled.vertexCode).not.toContain('let cornerTable');
    }

    const computeVariants = [VARIANT_RAIN_COMPUTE, VARIANT_DISCHARGE_COMPUTE];
    for (const variant of computeVariants) {
      const code = assembler.assembleCompute({
        template: variant.template,
        features: [...variant.features],
      });
      expect(code).not.toMatch(/\{\{[A-Z_]+\}\}/);
      expect(code).toContain('@compute @workgroup_size(64)');
      expect(code).toContain('fn cs_main(');
      expect(code).toContain('sampleHeightfield(');
    }
  });
});
