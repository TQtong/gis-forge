import { describe, expect, it } from 'vitest';
import { createShaderAssembler, variantKeyToString } from '../../src/packages/gpu/src/l2/shader-assembler.ts';
import { createUniformLayoutBuilder } from '../../src/packages/gpu/src/l2/uniform-layout.ts';
import { registerGlobeSurfaceShaders, GLOBE_SURFACE_VARIANT } from '../../src/packages/gpu/src/l2/globe-surface-shaders.ts';
import type { ShaderRenderTemplate } from '../../src/packages/gpu/src/l2/shader-types.ts';
import { GeoForgeError } from '../../src/packages/core/src/infra/errors.ts';
import vertex from '../../src/packages/gpu/src/wgsl/templates/vertex-template.wgsl?raw';
import fragment from '../../src/packages/gpu/src/wgsl/templates/fragment-template.wgsl?raw';

/** Create the real assembler and its current production surface registrations. */
function make() {
  const assembler = createShaderAssembler(createUniformLayoutBuilder());
  registerGlobeSurfaceShaders(assembler);
  return assembler;
}
const generic = { projection: 'mercator', geometry: 'polygon', style: 'fill_solid', features: [] };

describe('render template registration and program identity', () => {
  it('retains the legacy default and separates templates for the same module variant', () => {
    const assembler = make(), original = assembler.assemble(generic);
    expect(variantKeyToString(generic)).toBe('mercator|polygon|fill_solid|');
    assembler.registerRenderTemplate({ id: 'a', vertexCode: vertex, fragmentCode: fragment });
    assembler.registerRenderTemplate({ id: 'b', vertexCode: vertex, fragmentCode: fragment });
    const a = assembler.assemble({ ...generic, template: 'a' }), b = assembler.assemble({ ...generic, template: 'b' });
    expect(a.key).not.toBe(b.key); expect(a.key).not.toBe(original.key);
    expect(a.vertexCode).toBe(original.vertexCode); expect(a.fragmentCode).toBe(original.fragmentCode);
    expect(assembler.assemble({ ...generic, template: 'a' })).toBe(a);
  });

  it('snapshots templates and publishes only valid replacements', () => {
    const assembler = make(), key = { ...generic, template: 'custom' };
    const template = { id: 'custom', vertexCode: vertex, fragmentCode: fragment };
    assembler.registerRenderTemplate(template); const before = assembler.assemble(key);
    template.fragmentCode = 'external mutation'; expect(assembler.assemble(key)).toBe(before);
    for (const invalid of [null, {}, { ...template, id: '' }, { ...template, vertexCode: '' },
      { ...template, fragmentCode: 'no style module' },
      { id: 'custom', vertexCode: vertex + '\n{{UNSUPPORTED}}', fragmentCode: fragment }]) {
      expect(() => assembler.registerRenderTemplate(invalid as ShaderRenderTemplate)).toThrow(GeoForgeError);
      expect(assembler.assemble(key)).toBe(before);
    }
    assembler.registerRenderTemplate({ id: 'custom', vertexCode: vertex, fragmentCode: fragment + '\n// changed ABI revision' });
    const after = assembler.assemble(key); expect(after).not.toBe(before); expect(after.fragmentCode).toContain('changed ABI revision');
    assembler.unregisterRenderTemplate('custom'); expect(() => assembler.assemble(key)).toThrow('Unknown render template');
    expect(assembler.lastCompilationError?.message).toContain('Unknown render template');
  });

  it('applies style registration and Hook invalidation to the production surface program', () => {
    const assembler = make(), original = assembler.assemble(GLOBE_SURFACE_VARIANT);
    expect(original.vertexCode).toContain('fn projectPosition'); expect(original.vertexCode).toContain('fn processVertex');
    expect(original.fragmentCode).toContain('@group(3)'); expect(original.vertexCode + original.fragmentCode).not.toContain('{{');
    const style = assembler.getModule('style', 'globe-raster')!;
    assembler.registerModule({ ...style, wgslCode: 'fn computeColor(input: FragmentInput) -> vec4<f32> { return vec4<f32>(1.0); }' });
    const replacement = assembler.assemble(GLOBE_SURFACE_VARIANT); expect(replacement).not.toBe(original);
    expect(replacement.fragmentCode).not.toContain('textureSample(');
    assembler.registerHook({ id: 'tint', hookPoint: 'fragment_color_after_style', wgslCode: 'color.r = 0.25;' });
    expect(assembler.assemble(GLOBE_SURFACE_VARIANT).fragmentCode).toContain('color.r = 0.25;');
    assembler.unregisterHook('tint'); expect(assembler.assemble(GLOBE_SURFACE_VARIANT).fragmentCode).not.toContain('color.r = 0.25;');
    assembler.registerModule(style); expect(assembler.assemble(GLOBE_SURFACE_VARIANT).fragmentCode).toBe(original.fragmentCode);
  });

  it('rejects invalid template identities and reports unknown selections without poisoning valid cache entries', () => {
    const assembler = make(), before = assembler.assemble(GLOBE_SURFACE_VARIANT);
    for (const template of ['', '   ', null, 1]) {
      expect(() => assembler.assemble({ ...generic, template } as typeof generic)).toThrow(GeoForgeError);
    }
    expect(() => assembler.assemble({ ...generic, template: 'missing' })).toThrow('Unknown render template');
    expect(assembler.assemble(GLOBE_SURFACE_VARIANT)).toBe(before); expect(assembler.lastCompilationError).toBeUndefined();
  });
});
