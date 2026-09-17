struct FragmentInput { @builtin(position) position: vec4<f32> };
{{FEATURE_MODULES}}
{{STYLE_MODULE}}

@fragment
fn fs_main(input: FragmentInput) -> @location(0) vec4<f32> {
  return computeColor(input);
}
