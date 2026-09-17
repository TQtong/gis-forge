struct VertexInput { @builtin(vertex_index) index: u32 };
struct VertexOutput { @builtin(position) clipPosition: vec4<f32> };
{{PROJECTION_MODULE}}
{{GEOMETRY_MODULE}}
{{FEATURE_MODULES}}

@vertex
fn vs_main(input: VertexInput) -> VertexOutput {
  return processVertex(input);
}
