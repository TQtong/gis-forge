@group(3) @binding(0) var source: texture_2d<f32>;
fn computeColor(input: FragmentInput) -> vec4<f32> {
  let p = vec2<i32>(input.position.xy) * 2;
  let last = vec2<i32>(textureDimensions(source)) - vec2<i32>(1);
  // Sampling decodes sRGB before averaging; the sRGB attachment re-encodes it.
  return (textureLoad(source, min(p, last), 0)
    + textureLoad(source, min(p + vec2<i32>(1, 0), last), 0)
    + textureLoad(source, min(p + vec2<i32>(0, 1), last), 0)
    + textureLoad(source, min(p + vec2<i32>(1, 1), last), 0)) * 0.25;
}
