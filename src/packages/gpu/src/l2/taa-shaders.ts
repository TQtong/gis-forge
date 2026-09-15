/** L2 shader registration for Globe temporal antialiasing. */
import type { ShaderAssembler } from './shader-types.ts';
import taaFrame from '../wgsl/feature/taa-frame.wgsl?raw';
import taaProjection from '../wgsl/projection/globe-screen.wgsl?raw';
import taaGeometry from '../wgsl/geometry/globe-fullscreen.wgsl?raw';
import taaStyle from '../wgsl/style/globe-taa.wgsl?raw';

const TAA_VERTEX_TEMPLATE = `
struct VertexInput { @builtin(vertex_index) index: u32 };
struct VertexOutput { @builtin(position) clipPosition: vec4<f32> };
{{PROJECTION_MODULE}}
{{GEOMETRY_MODULE}}
@vertex fn vs_main(input: VertexInput) -> VertexOutput { return processVertex(input); }
`;
const TAA_FRAGMENT_TEMPLATE = `
struct FragmentInput { @builtin(position) position: vec4<f32> };
{{FEATURE_MODULES}}
{{STYLE_MODULE}}
@fragment fn fs_main(input: FragmentInput) -> TAAOutput { return computeColor(input); }
`;

/** Register TAA modules for a device-generation assembler.
 * @param assembler Device-generation ShaderAssembler.
 * @returns No value.
 * @stability internal
 * @example registerTAAShaders(assembler);
 */
export function registerTAAShaders(assembler: ShaderAssembler): void {
  assembler.registerRenderTemplate({ id: 'globe-taa', vertexCode: TAA_VERTEX_TEMPLATE, fragmentCode: TAA_FRAGMENT_TEMPLATE });
  assembler.registerModule({ type: 'feature', id: 'taa-frame', wgslCode: taaFrame });
  assembler.registerModule({ type: 'projection', id: 'globe-taa-screen', wgslCode: taaProjection });
  assembler.registerModule({ type: 'geometry', id: 'globe-taa-fullscreen', wgslCode: taaGeometry });
  assembler.registerModule({ type: 'style', id: 'globe-taa', wgslCode: taaStyle });
}
