struct VertexInput {
  @location(0) direction: vec3<f32>,
  @location(1) photometry: vec4<f32>,
  @builtin(vertex_index) vertexIndex: u32,
};
struct VertexOutput {
  @builtin(position) clipPosition: vec4<f32>,
  @location(0) @interpolate(flat) center: vec2<f32>,
  @location(1) @interpolate(flat) radiance: vec3<f32>,
};
{{FEATURE_MODULES}}
{{PROJECTION_MODULE}}
{{GEOMETRY_MODULE}}
@vertex fn vs_main(input: VertexInput) -> VertexOutput { return processVertex(input); }
