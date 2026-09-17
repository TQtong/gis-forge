@group(2) @binding(0) var csmColor: texture_2d<f32>;
@group(2) @binding(1) var csmVisibility: texture_2d<f32>;

fn computeColor(input: FragmentInput) -> vec4<f32> {
  let pixel = vec2<i32>(input.position.xy);
  let color = textureLoad(csmColor, pixel, 0);
  let visibility = textureLoad(csmVisibility, pixel, 0).r;
  return vec4<f32>(color.rgb * clamp(visibility, 0.0, 1.0), color.a);
}
