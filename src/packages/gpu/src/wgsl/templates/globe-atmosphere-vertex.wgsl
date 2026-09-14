// Only the VP prefix of the production 96-byte camera binding is consumed by this stage.
struct CameraUniforms { vpMatrix: mat4x4<f32> };
@group(0) @binding(0) var<uniform> camera: CameraUniforms;
struct VertexInput {
  @location(0) position: vec3<f32>,
  @location(1) normal: vec3<f32>,
  @location(2) uv: vec2<f32>,
};
struct VertexOutput {
  @builtin(position) clipPosition: vec4<f32>,
  @location(0) posRTE: vec3<f32>,
  @location(1) normal: vec3<f32>,
  {{EXTRA_VARYINGS}}
};
{{FEATURE_MODULES}}
{{PROJECTION_MODULE}}
{{GEOMETRY_MODULE}}
@vertex fn vs_main(input: VertexInput) -> VertexOutput {
  var worldPos = input.position;
  // HOOK: vertex_position_before_projection
  var adjustedInput = input;
  adjustedInput.position = worldPos;
  var output = processVertex(adjustedInput);
  // HOOK: vertex_position_after_projection
  // HOOK: vertex_output_custom
  return output;
}
