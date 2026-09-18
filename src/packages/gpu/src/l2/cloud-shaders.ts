/** L2 shader registration for the procedural Globe volume-cloud pass. */
import type { ShaderAssembler } from './shader-types.ts';
import cloudFrame from '../wgsl/feature/cloud-frame.wgsl?raw';
import cloudProjection from '../wgsl/projection/globe-screen.wgsl?raw';
import cloudGeometry from '../wgsl/geometry/globe-fullscreen.wgsl?raw';
import cloudStyle from '../wgsl/style/globe-clouds.wgsl?raw';
import cloudHistoryStyle from '../wgsl/style/globe-cloud-history.wgsl?raw';
import cloudResolveStyle from '../wgsl/style/globe-cloud-resolve.wgsl?raw';

const CLOUD_VERTEX_TEMPLATE = `
struct VertexInput { @builtin(vertex_index) index: u32 };
struct VertexOutput { @builtin(position) clipPosition: vec4<f32> };
{{PROJECTION_MODULE}}
{{GEOMETRY_MODULE}}
@vertex fn vs_main(input: VertexInput) -> VertexOutput { return processVertex(input); }
`;
const CLOUD_FRAGMENT_TEMPLATE = `
struct FragmentInput { @builtin(position) position: vec4<f32> };
{{FEATURE_MODULES}}
{{STYLE_MODULE}}
@fragment fn fs_main(input: FragmentInput) -> CloudOutput { return computeColor(input); }
`;
const CLOUD_HISTORY_FRAGMENT_TEMPLATE = `
struct FragmentInput { @builtin(position) position: vec4<f32> };
{{FEATURE_MODULES}}
{{STYLE_MODULE}}
@fragment fn fs_main(input: FragmentInput) -> CloudOutput { return computeColor(input); }
`;
const CLOUD_RESOLVE_FRAGMENT_TEMPLATE = `
struct FragmentInput { @builtin(position) position: vec4<f32> };
{{FEATURE_MODULES}}
{{STYLE_MODULE}}
@fragment fn fs_main(input: FragmentInput) -> CloudResolveOutput { return computeColor(input); }
`;
const CLOUD_SHADOW_FRAGMENT_TEMPLATE = `
struct FragmentInput { @builtin(position) position: vec4<f32> };
{{FEATURE_MODULES}}
{{STYLE_MODULE}}
@fragment fn fs_main(input: FragmentInput) -> CloudShadowOutput { return computeShadow(input); }
`;

/** Register cloud template/modules for the current device generation.
 * @param assembler Device-generation ShaderAssembler.
 * @returns No value; no GPU resources are allocated.
 * @stability internal
 * @example registerCloudShaders(assembler);
 */
export function registerCloudShaders(assembler: ShaderAssembler): void {
  assembler.registerRenderTemplate({ id: 'globe-clouds', vertexCode: CLOUD_VERTEX_TEMPLATE, fragmentCode: CLOUD_FRAGMENT_TEMPLATE });
  assembler.registerRenderTemplate({ id: 'globe-cloud-history', vertexCode: CLOUD_VERTEX_TEMPLATE, fragmentCode: CLOUD_HISTORY_FRAGMENT_TEMPLATE });
  assembler.registerRenderTemplate({ id: 'globe-cloud-resolve', vertexCode: CLOUD_VERTEX_TEMPLATE, fragmentCode: CLOUD_RESOLVE_FRAGMENT_TEMPLATE });
  assembler.registerRenderTemplate({ id: 'globe-cloud-shadow', vertexCode: CLOUD_VERTEX_TEMPLATE, fragmentCode: CLOUD_SHADOW_FRAGMENT_TEMPLATE });
  assembler.registerModule({ type: 'feature', id: 'cloud-frame', wgslCode: cloudFrame });
  assembler.registerModule({ type: 'projection', id: 'globe-cloud-screen', wgslCode: cloudProjection });
  assembler.registerModule({ type: 'geometry', id: 'globe-cloud-fullscreen', wgslCode: cloudGeometry });
  assembler.registerModule({ type: 'style', id: 'globe-clouds', wgslCode: cloudStyle });
  assembler.registerModule({ type: 'style', id: 'globe-cloud-history', wgslCode: cloudHistoryStyle });
  assembler.registerModule({ type: 'style', id: 'globe-cloud-resolve', wgslCode: cloudResolveStyle });
}
