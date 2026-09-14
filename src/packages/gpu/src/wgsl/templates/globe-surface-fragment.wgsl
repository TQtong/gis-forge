struct FragmentInput {
  @location(0) uv: vec2<f32>,
  @location(1) normal: vec3<f32>,
  @location(2) viewDir: vec3<f32>,
  {{EXTRA_VARYINGS}}
};
@group(3) @binding(0) var tileSampler: sampler;
@group(3) @binding(1) var tileTexture: texture_2d<f32>;
{{FEATURE_MODULES}}
{{STYLE_MODULE}}
@fragment fn fs_main(input: FragmentInput) -> @location(0) vec4<f32> {
  // HOOK: fragment_color_before_style
  var color = computeColor(input);
  // HOOK: fragment_color_after_style
  // HOOK: fragment_alpha
  // HOOK: fragment_discard
  return color;
}
