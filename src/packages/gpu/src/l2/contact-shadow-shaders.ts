/** ShaderAssembler registration for the depth-only screen-space contact shadow. */
import type { ShaderAssembler } from './shader-types.ts';
import frame from '../wgsl/feature/contact-shadow-frame.wgsl?raw';
import projection from '../wgsl/projection/globe-screen.wgsl?raw';
import geometry from '../wgsl/geometry/globe-fullscreen.wgsl?raw';
import style from '../wgsl/style/globe-contact-shadow.wgsl?raw';

const VERTEX = `struct VertexInput { @builtin(vertex_index) index: u32 };
struct VertexOutput { @builtin(position) clipPosition: vec4<f32> };
{{PROJECTION_MODULE}}
{{GEOMETRY_MODULE}}
@vertex fn vs_main(input: VertexInput) -> VertexOutput { return processVertex(input); }`;
const FRAGMENT = `struct FragmentInput { @builtin(position) position: vec4<f32> };
{{FEATURE_MODULES}}
{{STYLE_MODULE}}
@fragment fn fs_main(input: FragmentInput) -> @location(0) vec4<f32> { return computeColor(input); }`;

/** Register the contact shadow render template and its complete modules. @param assembler Owning shader assembler. @returns No value. @stability internal @example registerContactShadowShaders(assembler); */
export function registerContactShadowShaders(assembler: ShaderAssembler): void {
  assembler.registerRenderTemplate({ id: 'globe-contact-shadow', vertexCode: VERTEX, fragmentCode: FRAGMENT });
  assembler.registerModule({ type: 'feature', id: 'contact-shadow-frame', wgslCode: frame });
  assembler.registerModule({ type: 'projection', id: 'globe-contact-shadow-screen', wgslCode: projection });
  assembler.registerModule({ type: 'geometry', id: 'globe-contact-shadow-fullscreen', wgslCode: geometry });
  assembler.registerModule({ type: 'style', id: 'globe-contact-shadow', wgslCode: style });
}
