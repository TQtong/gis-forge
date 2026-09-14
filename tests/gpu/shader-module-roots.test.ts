import { describe, expect, it } from 'vitest';
import { createShaderAssembler } from '../../src/packages/gpu/src/l2/shader-assembler.ts';
import { createUniformLayoutBuilder } from '../../src/packages/gpu/src/l2/uniform-layout.ts';

const variant = { projection: 'shared', geometry: 'shared', style: 'shared', features: [] };

/** Register deliberately identical ids across all three independently selected module types. */
function make() {
  const assembler = createShaderAssembler(createUniformLayoutBuilder());
  assembler.registerModule({ type: 'projection', id: 'shared', wgslCode: 'fn selectedProjection() {}' });
  assembler.registerModule({ type: 'geometry', id: 'shared', wgslCode: 'fn selectedGeometry() {}' });
  assembler.registerModule({ type: 'style', id: 'shared', wgslCode: 'fn selectedStyle() {}' });
  return assembler;
}

describe('typed roots in ShaderAssembler dependency expansion', () => {
  it('keeps each explicitly selected type when ids overlap', () => {
    const shader = make().assemble(variant);
    expect(shader.vertexCode.match(/fn selectedProjection/g)).toHaveLength(1);
    expect(shader.vertexCode.match(/fn selectedGeometry/g)).toHaveLength(1);
    expect(shader.fragmentCode.match(/fn selectedStyle/g)).toHaveLength(1);
    expect(shader.fragmentCode).not.toContain('selectedProjection');
    expect(shader.vertexCode).not.toContain('selectedStyle');
  });

  it('expands the chosen root dependencies in order and still rejects missing dependencies and cycles', () => {
    const assembler = make();
    assembler.registerModule({ type: 'feature', id: 'geometry-helper', wgslCode: 'fn helper() {}' });
    const geometry = { type: 'geometry' as const, id: 'shared', wgslCode: 'fn selectedGeometry() {}', dependencies: ['geometry-helper'] };
    assembler.registerModule(geometry);
    const shader = assembler.assemble(variant);
    expect(shader.vertexCode.indexOf('fn helper')).toBeLessThan(shader.vertexCode.indexOf('fn selectedGeometry'));
    expect(shader.vertexCode.match(/fn helper/g)).toHaveLength(1);
    assembler.registerModule({ ...geometry, dependencies: ['missing-helper'] });
    expect(() => assembler.assemble(variant)).toThrow('unresolved module dependency');
    assembler.registerModule(geometry);
    assembler.registerModule({ type: 'feature', id: 'geometry-helper', wgslCode: 'fn helper() {}', dependencies: ['shared'] });
    expect(() => assembler.assemble(variant)).toThrow('circular module dependency');
  });
});
