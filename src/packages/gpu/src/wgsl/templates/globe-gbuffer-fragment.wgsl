struct FragmentInput {
  @builtin(position) position: vec4<f32>,
  @location(0) uv: vec2<f32>,
  @location(1) normal: vec3<f32>,
  @location(2) previousClip: vec4<f32>,
  @location(3) @interpolate(linear) currentUV: vec2<f32>,
  {{EXTRA_VARYINGS}}
};
struct GBufferOutput {
  @location(0) albedo: vec4<f32>,
  @location(1) normal: vec4<f32>,
  @location(2) velocity: vec2<f32>,
};
@group(3) @binding(0) var tileSampler: sampler;
@group(3) @binding(1) var tileTexture: texture_2d<f32>;
{{FEATURE_MODULES}}
{{STYLE_MODULE}}
@fragment fn fs_main(input: FragmentInput) -> GBufferOutput {
  // HOOK: fragment_color_before_style
  var color = computeColor(input);
  // HOOK: fragment_color_after_style
  // HOOK: fragment_alpha
  // HOOK: fragment_discard
  var output: GBufferOutput;
  output.albedo = color;
  output.normal = vec4<f32>(normalize(input.normal), 0.0);
  output.velocity = vec2<f32>(0.0);
  // First frames and points behind the previous camera have no usable history.
  if (camera.historyValid > 0.5 && input.previousClip.w > 0.0) {
    let previousNDC = input.previousClip.xy / input.previousClip.w;
    let previousUV = previousNDC * vec2<f32>(0.5, -0.5) + vec2<f32>(0.5);
    // Offscreen history is unusable and can overflow half-float storage near the old camera plane.
    if (all(previousUV >= vec2<f32>(0.0)) && all(previousUV <= vec2<f32>(1.0))) {
      output.velocity = previousUV - input.currentUV;
      output.normal.a = 1.0;
    }
  }
  return output;
}
