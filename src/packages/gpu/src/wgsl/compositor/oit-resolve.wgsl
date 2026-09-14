@group(0) @binding(0) var background_color: texture_2d<f32>;
@group(0) @binding(1) var accumulated_color: texture_2d<f32>;
@group(0) @binding(2) var accumulated_reveal: texture_2d<f32>;
@fragment fn fs_main(input: VertexOutput) -> @location(0) vec4f {
  let pixel = vec2i(input.position.xy);
  let background = textureLoad(background_color, pixel, 0);
  let accumulated = textureLoad(accumulated_color, pixel, 0);
  let reveal = clamp(textureLoad(accumulated_reveal, pixel, 0).x, 0.0, 1.0);
  if (accumulated.a == 0.0) { return background; }
  let coverage = 1.0 - reveal;
  let mean_color = accumulated.rgb / accumulated.a;
  return vec4f(mean_color * coverage + background.rgb * reveal, coverage + background.a * reveal);
}
