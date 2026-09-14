/** L2 modules for the existing Globe sky background and additive atmosphere shell. */
import type { ShaderAssembler, ShaderVariantKey } from './shader-types.ts';
import skyUniforms from '../wgsl/templates/globe-sky-uniforms.wgsl?raw';
import skyVertex from '../wgsl/templates/globe-sky-vertex.wgsl?raw';
import skyFragment from '../wgsl/templates/globe-sky-fragment.wgsl?raw';
import skyProjection from '../wgsl/projection/globe-sky.wgsl?raw';
import skyGeometry from '../wgsl/geometry/globe-sky.wgsl?raw';
import skyStyle from '../wgsl/style/globe-sky-gradient.wgsl?raw';
import atmoVertex from '../wgsl/templates/globe-atmosphere-vertex.wgsl?raw';
import atmoFragment from '../wgsl/templates/globe-atmosphere-fragment.wgsl?raw';
import rtcProjection from '../wgsl/projection/globe-rtc.wgsl?raw';
import atmoGeometry from '../wgsl/geometry/globe-atmosphere.wgsl?raw';
import atmoStyle from '../wgsl/style/globe-atmosphere-shell.wgsl?raw';

/** Existing gradient background, with finite Reversed-Z near/far ray reconstruction. */
export const GLOBE_SKY_VARIANT: ShaderVariantKey = Object.freeze({
  template: 'globe-sky', projection: 'globe-sky', geometry: 'globe-sky',
  style: 'globe-sky-gradient', features: Object.freeze([]),
});

/** Existing additive shell; physical atmosphere scattering is a separate rendering stage. */
export const GLOBE_ATMOSPHERE_VARIANT: ShaderVariantKey = Object.freeze({
  template: 'globe-atmosphere', projection: 'globe-rtc', geometry: 'globe-atmosphere',
  style: 'globe-atmosphere-shell', features: Object.freeze([]),
});

/**
 * Register the production background modules on the owning device generation's assembler.
 * @param assembler Shader service owned by the caller; registration invalidates its assembly cache.
 * @returns No return value; no GPU resources are allocated.
 * @stability experimental
 * @example registerGlobeEnvironmentShaders(assembler);
 */
export function registerGlobeEnvironmentShaders(assembler: ShaderAssembler): void {
  // Sky uniforms are shared verbatim by both stages so the 96-byte ABI cannot diverge.
  assembler.registerRenderTemplate({ id: 'globe-sky',
    vertexCode: `${skyUniforms}\n${skyVertex}`, fragmentCode: `${skyUniforms}\n${skyFragment}` });
  assembler.registerModule({ type: 'projection', id: 'globe-sky', wgslCode: skyProjection });
  assembler.registerModule({ type: 'geometry', id: 'globe-sky', wgslCode: skyGeometry });
  assembler.registerModule({ type: 'style', id: 'globe-sky-gradient', wgslCode: skyStyle });

  // The shell uses the same RTC projection as the surface, without requiring its tile uniforms.
  assembler.registerRenderTemplate({ id: 'globe-atmosphere', vertexCode: atmoVertex, fragmentCode: atmoFragment });
  assembler.registerModule({ type: 'projection', id: 'globe-rtc', wgslCode: rtcProjection });
  assembler.registerModule({ type: 'geometry', id: 'globe-atmosphere', wgslCode: atmoGeometry });
  assembler.registerModule({ type: 'style', id: 'globe-atmosphere-shell', wgslCode: atmoStyle });
}
