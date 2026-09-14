// Imagery is sampled from an sRGB texture, so filtering and this output are linear.
fn computeColor(input: FragmentInput) -> vec4<f32> {
  let color = textureSample(tileTexture, tileSampler, input.uv);
  return vec4<f32>(color.rgb, color.a * tile.opacity);
}
