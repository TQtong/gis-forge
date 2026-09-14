@group(3) @binding(0) var albedoTexture: texture_2d<f32>;
@group(3) @binding(1) var normalTexture: texture_2d<f32>;
@group(3) @binding(2) var depthTexture: texture_depth_2d;
fn computeColor(input: FragmentInput) -> vec4<f32> {
  let pixel = vec2<i32>(input.position.xy);
  // Exactly zero is the Reversed-Z background; tiny positive distant depths remain valid.
  if (textureLoad(depthTexture, pixel, 0) == 0.0) { discard; }
  let albedo = textureLoad(albedoTexture, pixel, 0);
  let normal = normalize(textureLoad(normalTexture, pixel, 0).xyz);
  let lighting = 0.3 + 0.7 * max(dot(normal, camera.sunDirection), 0.0);
  // Premultiplied coverage blends only color; normals and depth retain geometric meaning.
  return vec4<f32>(albedo.rgb * lighting * albedo.a, albedo.a);
}
