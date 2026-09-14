struct VertexInput { @builtin(vertex_index) index: u32 };
struct VertexOutput { @builtin(position) clipPosition: vec4<f32> };
{{FEATURE_MODULES}}
{{PROJECTION_MODULE}}
{{GEOMETRY_MODULE}}
@vertex fn vs_main(input: VertexInput) -> VertexOutput {
  var worldPos = vec3<f32>(0.0);
  // HOOK: vertex_position_before_projection
  var output = processVertex(input);
  // HOOK: vertex_position_after_projection
  // HOOK: vertex_output_custom
  return output;
}
