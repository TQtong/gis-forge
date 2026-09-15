/** ShaderAssembler variants for the production MRT, linear HDR and display chain. */
import type { ShaderAssembler, ShaderVariantKey } from './shader-types.ts';
import type { PipelineDescriptor } from './pipeline-cache.ts';
import { createGlobePipelineDescriptor } from './globe-pipeline-descriptors.ts';
import camera from '../wgsl/templates/globe-motion-uniforms.wgsl?raw';
import surfaceUniforms from '../wgsl/templates/globe-surface-uniforms.wgsl?raw';
import vertex from '../wgsl/templates/globe-gbuffer-vertex.wgsl?raw';
import fragment from '../wgsl/templates/globe-gbuffer-fragment.wgsl?raw';
import geometry from '../wgsl/geometry/globe-gbuffer.wgsl?raw';
import albedo from '../wgsl/style/globe-albedo.wgsl?raw';
import fullscreenVertex from '../wgsl/templates/globe-fullscreen-vertex.wgsl?raw';
import fullscreenFragment from '../wgsl/templates/globe-fullscreen-fragment.wgsl?raw';
import fullscreenGeometry from '../wgsl/geometry/globe-fullscreen.wgsl?raw';
import screenProjection from '../wgsl/projection/globe-screen.wgsl?raw';
import lighting from '../wgsl/style/globe-lighting.wgsl?raw';
import display from '../wgsl/style/globe-display.wgsl?raw';
import colorSpace from '../wgsl/feature/globe-color-space.wgsl?raw';
import skyUniforms from '../wgsl/templates/globe-sky-uniforms.wgsl?raw';
import skyVertex from '../wgsl/templates/globe-sky-vertex.wgsl?raw';
import skyFragment from '../wgsl/templates/globe-sky-fragment.wgsl?raw';
import atmoVertex from '../wgsl/templates/globe-atmosphere-vertex.wgsl?raw';
import atmoFragment from '../wgsl/templates/globe-atmosphere-fragment.wgsl?raw';
import solarDisc from '../wgsl/feature/globe-solar-disc.wgsl?raw';
import solarGeometry from '../wgsl/geometry/globe-solar-sky.wgsl?raw';
import lunarDisc from '../wgsl/feature/globe-lunar-disc.wgsl?raw';
import lunarMip from '../wgsl/style/globe-lunar-mip.wgsl?raw';
import starUniforms from '../wgsl/templates/globe-star-uniforms.wgsl?raw';
import starVertex from '../wgsl/templates/globe-star-vertex.wgsl?raw';
import starFragment from '../wgsl/templates/globe-star-fragment.wgsl?raw';
import starProjection from '../wgsl/projection/globe-stars.wgsl?raw';
import starGeometry from '../wgsl/geometry/globe-stars.wgsl?raw';
import starStyle from '../wgsl/style/globe-stars.wgsl?raw';

/** Actual scene stages; physical atmosphere replaces the baseline shell in S2. */
export type GlobeFramePipelineKind = 'gbuffer' | 'sky' | 'atmosphere' | 'lighting' | 'display';
/** Shared camera byte size, including motion data; the first 96 bytes retain the old ABI. */
export const GLOBE_FRAME_UNIFORM_BYTES = 192;

/**
 * Register deferred variants after the base Globe surface/environment modules.
 * @param assembler Owning shader service, already containing RTC and background modules.
 * @returns No return value; only CPU module descriptions are installed.
 * @stability experimental
 * @example registerGlobeDeferredShaders(assembler);
 */
export function registerGlobeDeferredShaders(assembler: ShaderAssembler): void {
  // Reuse the object block verbatim while replacing only the camera block with the motion ABI.
  const tile = surfaceUniforms.slice(surfaceUniforms.indexOf('struct TileParams'))
    .replace('@group(0) @binding(0) var<uniform> camera: CameraUniforms;', '');
  assembler.registerRenderTemplate({ id: 'globe-gbuffer', vertexCode: camera + tile + vertex,
    fragmentCode: camera + tile + fragment });
  assembler.registerModule({ type: 'geometry', id: 'globe-gbuffer', wgslCode: geometry });
  assembler.registerModule({ type: 'style', id: 'globe-albedo', wgslCode: albedo });
  assembler.registerModule({ type: 'feature', id: 'globe-color-space', wgslCode: colorSpace });
  assembler.registerModule({ type: 'feature', id: 'globe-solar-disc', wgslCode: solarDisc });
  assembler.registerModule({ type: 'feature', id: 'globe-lunar-disc', wgslCode: lunarDisc });
  assembler.registerModule({ type: 'geometry', id: 'globe-solar-sky', wgslCode: solarGeometry });
  assembler.registerModule({ type: 'projection', id: 'globe-screen', wgslCode: screenProjection });
  assembler.registerModule({ type: 'geometry', id: 'globe-fullscreen', wgslCode: fullscreenGeometry });
  assembler.registerModule({ type: 'style', id: 'globe-lighting', wgslCode: lighting });
  assembler.registerModule({ type: 'style', id: 'globe-display', wgslCode: display });
  assembler.registerModule({ type: 'style', id: 'globe-lunar-mip', wgslCode: lunarMip });
  assembler.registerRenderTemplate({ id: 'globe-lighting', vertexCode: fullscreenVertex,
    fragmentCode: camera + fullscreenFragment });
  assembler.registerRenderTemplate({ id: 'globe-display', vertexCode: fullscreenVertex, fragmentCode: fullscreenFragment });

  // Legacy artistic background colors were authored in display space. Decode once before HDR blending.
  const linearReturn = 'return vec4<f32>(globeSRGBToLinear(color.rgb), color.a);';
  // Extend only the production ABI. Existing direct gradient templates still accept 96 bytes.
  const solarUniforms = skyUniforms.replace('_pad: vec3<f32>,',
    '_pad: vec3<f32>,\n  sunDirectionAndChord: vec4<f32>,\n  sunRadianceAndEnabled: vec4<f32>,\n'
    + '  moonDirectionAndRadius: vec4<f32>,\n  moonLightAndChord: vec4<f32>,\n  moonFixedToECEF: mat3x3<f32>,\n  moonRadianceAndEnabled: vec4<f32>,');
  const solarVarying = '@location(0) rayDir: vec3<f32>,\n  @location(1) solarRayDir: vec3<f32>,';
  assembler.registerModule({ type: 'projection', id: 'globe-stars', wgslCode: starProjection });
  assembler.registerModule({ type: 'geometry', id: 'globe-stars', wgslCode: starGeometry });
  assembler.registerModule({ type: 'style', id: 'globe-stars', wgslCode: starStyle });
  assembler.registerRenderTemplate({ id: 'globe-stars', vertexCode: starUniforms + starVertex,
    fragmentCode: solarUniforms + starUniforms + starFragment });
  assembler.registerRenderTemplate({ id: 'globe-linear-sky',
    vertexCode: solarUniforms + skyVertex.replace('@location(0) rayDir: vec3<f32>,', solarVarying),
    fragmentCode: solarUniforms + skyFragment.replace('@location(0) rayDir: vec3<f32>,', solarVarying)
      .replace('return color;', 'let moon = globeLunarRadiance(input.solarRayDir);\n'
        + '  return vec4<f32>(globeSRGBToLinear(color.rgb) * sky._pad.x + globeSolarRadiance(input.solarRayDir) * (1.0 - moon.a) + moon.rgb * moon.a, color.a);') });
  assembler.registerRenderTemplate({ id: 'globe-linear-atmosphere', vertexCode: atmoVertex,
    fragmentCode: atmoFragment.replace('return color;', linearReturn) });
}

/**
 * Build a cached pipeline descriptor for a production frame stage.
 * @param kind Stage to compile.
 * @param surfaceFormat Final canvas format; HDR intermediates always use rgba16float.
 * @returns Independent serializable pipeline description.
 * @stability experimental
 * @example await cache.getOrCreateAsync(createGlobeFramePipelineDescriptor('gbuffer', format));
 */
export function createGlobeFramePipelineDescriptor(kind: GlobeFramePipelineKind, surfaceFormat: GPUTextureFormat): PipelineDescriptor {
  const base = createGlobePipelineDescriptor(kind === 'gbuffer' ? 'surface' : kind === 'atmosphere' ? 'atmosphere' : 'sky',
    kind === 'display' ? surfaceFormat : 'rgba16float');
  if (kind === 'gbuffer') return { ...base,
    shaderVariant: { template: 'globe-gbuffer', projection: 'globe-rtc', geometry: 'globe-gbuffer', style: 'globe-albedo', features: [] },
    colorTargets: [{ format: 'rgba8unorm' }, { format: 'rgba16float' }, { format: 'rg16float' }], blendState: undefined };
  if (kind === 'sky' || kind === 'atmosphere') return { ...base, depthFormat: null,
    bindGroupLayouts: kind === 'sky' ? [base.bindGroupLayouts![0]!, { entries: [] }, { entries: [] }, { entries: [
      { binding: 0, visibility: 2, sampler: { type: 'filtering' } },
      { binding: 1, visibility: 2, texture: { sampleType: 'float' } },
    ] }] : base.bindGroupLayouts,
    shaderVariant: { ...base.shaderVariant, template: `globe-linear-${kind}`,
      geometry: kind === 'sky' ? 'globe-solar-sky' : base.shaderVariant.geometry,
      features: kind === 'sky' ? ['globe-color-space', 'globe-solar-disc', 'globe-lunar-disc'] : ['globe-color-space'] } };
  const shaderVariant: ShaderVariantKey = { template: `globe-${kind}`, projection: 'globe-screen', geometry: 'globe-fullscreen',
    style: `globe-${kind}`, features: kind === 'display' ? ['globe-color-space'] : [] };
  const textures: GPUBindGroupLayoutEntry[] = kind === 'lighting' ? [
    { binding: 0, visibility: 2, texture: { sampleType: 'float' } },
    { binding: 1, visibility: 2, texture: { sampleType: 'float' } },
    { binding: 2, visibility: 2, texture: { sampleType: 'depth' } },
  ] : [{ binding: 0, visibility: 2, texture: { sampleType: 'float' } }];
  return { ...base, shaderVariant, depthFormat: null,
    bindGroupLayouts: [base.bindGroupLayouts![0]!, { entries: [] }, { entries: [] }, { entries: textures }],
    blendState: kind === 'lighting' ? {
      color: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha' },
      alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha' },
    } : undefined };
}
