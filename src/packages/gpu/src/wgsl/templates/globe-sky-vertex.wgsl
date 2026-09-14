// The fullscreen triangle generates its own positions; no vertex buffer is required.
struct VertexInput { position: vec3<f32> };
struct VertexOutput {
  @builtin(position) clipPosition: vec4<f32>,
  @location(0) rayDir: vec3<f32>,
  {{EXTRA_VARYINGS}}
};
{{FEATURE_MODULES}}
{{PROJECTION_MODULE}}
{{GEOMETRY_MODULE}}
@vertex fn vs_main(@builtin(vertex_index) vertexIndex: u32) -> VertexOutput {
  let uv = vec2<f32>(f32((vertexIndex << 1u) & 2u), f32(vertexIndex & 2u));
  var worldPos = vec3<f32>(uv * 2.0 - 1.0, 0.0);
  // HOOK: vertex_position_before_projection
  var input: VertexInput;
  input.position = worldPos;
  var output = processVertex(input);
  // HOOK: vertex_position_after_projection
  // HOOK: vertex_output_custom
  return output;
}
