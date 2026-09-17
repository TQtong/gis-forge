// Imagery is sampled from an sRGB texture, so filtering and this output are linear.
fn computeColor(input: FragmentInput) -> vec4<f32> {
  // Demo geometry uses UV.x outside the imagery domain as a material discriminator so the
  // local effects scene remains readable without allocating a second texture/pipeline variant.
  if (tile.opacity > 1.5) {
    let terrainColor = vec3<f32>(0.18, 0.34, 0.11);
    let buildingColor = vec3<f32>(0.52, 0.64, 0.82);
    return vec4<f32>(select(terrainColor, buildingColor, input.uv.x > 1.5), 1.0);
  }
  let color = textureSample(tileTexture, tileSampler, input.uv);
  return vec4<f32>(color.rgb, color.a * tile.opacity);
}
