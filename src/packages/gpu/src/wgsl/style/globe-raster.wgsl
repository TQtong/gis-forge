// Preserve the current forward surface lighting while S1 prepares the linear MRT path.
// Atmosphere and HDR lighting will replace this stage through explicit render variants.
fn computeColor(input: FragmentInput) -> vec4<f32> {
  let color = textureSample(tileTexture, tileSampler, input.uv);
  let N = normalize(input.normal);
  let nDotL = max(dot(N, camera.sunDirection), 0.0);
  let lighting = 0.3 + nDotL * 0.7;
  return vec4<f32>(color.rgb * lighting, color.a * tile.opacity);
}
