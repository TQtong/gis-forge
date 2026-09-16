struct ShadowUniforms {
  lightVP: mat4x4<f32>,
};

@group(0) @binding(0) var<uniform> shadow: ShadowUniforms;

{{PROJECTION_MODULE}}
{{GEOMETRY_MODULE}}
{{FEATURE_MODULES}}

struct VertexInput {
  @location(0) position: vec3<f32>,
};

struct VertexOutput {
  @builtin(position) clipPosition: vec4<f32>,
};

@vertex
fn vs_main(input: VertexInput) -> VertexOutput {
  var output: VertexOutput;
  output.clipPosition = shadow.lightVP * vec4<f32>(input.position, 1.0);
  return output;
}
