/** L2 Globe surface modules: RTC projection, interpolated geometry and raster styling. */
import type { ShaderAssembler, ShaderVariantKey } from './shader-types.ts';
import uniforms from '../wgsl/templates/globe-surface-uniforms.wgsl?raw';
import vertex from '../wgsl/templates/globe-surface-vertex.wgsl?raw';
import fragment from '../wgsl/templates/globe-surface-fragment.wgsl?raw';
import projection from '../wgsl/projection/globe-rtc.wgsl?raw';
import geometry from '../wgsl/geometry/globe-surface.wgsl?raw';
import style from '../wgsl/style/globe-raster.wgsl?raw';

/** Forward surface variant; the template preserves the production 32-byte RTC vertex ABI. */
export const GLOBE_SURFACE_VARIANT: ShaderVariantKey = Object.freeze({
  template: 'globe-surface', projection: 'globe-rtc', geometry: 'globe-surface',
  style: 'globe-raster', features: Object.freeze([]),
});

/**
 * Register reusable surface modules on an owner-supplied assembler, without allocating GPU resources.
 * @param assembler Device-generation shader service; registration invalidates earlier assemblies.
 * @returns No return value.
 * @stability experimental
 * @example registerGlobeSurfaceShaders(assembler);
 */
export function registerGlobeSurfaceShaders(assembler: ShaderAssembler): void {
  // One declaration source keeps the vertex/fragment uniform offsets identical.
  assembler.registerRenderTemplate({ id: 'globe-surface',
    vertexCode: `${uniforms}\n${vertex}`, fragmentCode: `${uniforms}\n${fragment}` });
  assembler.registerModule({ type: 'projection', id: 'globe-rtc', wgslCode: projection });
  assembler.registerModule({ type: 'geometry', id: 'globe-surface', wgslCode: geometry });
  assembler.registerModule({ type: 'style', id: 'globe-raster', wgslCode: style });
}
