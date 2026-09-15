/** L2 shader registration for the linear HDR optics compositor. */
import type { ShaderAssembler } from './shader-types.ts';
import opticsFrame from '../wgsl/feature/optics-frame.wgsl?raw';
import opticsProjection from '../wgsl/projection/globe-screen.wgsl?raw';
import opticsGeometry from '../wgsl/geometry/globe-fullscreen.wgsl?raw';
import opticsStyle from '../wgsl/style/globe-optics.wgsl?raw';

const OPTICS_VERTEX_TEMPLATE = `
struct VertexInput { @builtin(vertex_index) index: u32 };
struct VertexOutput { @builtin(position) clipPosition: vec4<f32> };
{{PROJECTION_MODULE}}
{{GEOMETRY_MODULE}}
@vertex fn vs_main(input: VertexInput) -> VertexOutput { return processVertex(input); }
`;
const OPTICS_FRAGMENT_TEMPLATE = `
struct FragmentInput { @builtin(position) position: vec4<f32> };
{{FEATURE_MODULES}}
{{STYLE_MODULE}}
@fragment fn fs_main(input: FragmentInput) -> @location(0) vec4<f32> { return computeColor(input); }
`;

/** Register optics modules for one device-generation assembler.
 * @param assembler Device-generation ShaderAssembler.
 * @returns No value.
 * @stability internal
 * @example registerOpticsShaders(assembler);
 */
export function registerOpticsShaders(assembler: ShaderAssembler): void {
  assembler.registerRenderTemplate({ id: 'globe-optics', vertexCode: OPTICS_VERTEX_TEMPLATE, fragmentCode: OPTICS_FRAGMENT_TEMPLATE });
  assembler.registerModule({ type: 'feature', id: 'optics-frame', wgslCode: opticsFrame });
  assembler.registerModule({ type: 'projection', id: 'globe-optics-screen', wgslCode: opticsProjection });
  assembler.registerModule({ type: 'geometry', id: 'globe-optics-fullscreen', wgslCode: opticsGeometry });
  assembler.registerModule({ type: 'style', id: 'globe-optics', wgslCode: opticsStyle });
}
