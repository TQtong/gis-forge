// The depth-only template owns the light matrix multiply. This module keeps
// the projection stage explicit so ShaderAssembler can validate the variant.
fn projectShadowPosition(worldPos: vec3<f32>) -> vec4<f32> {
  return shadow.lightVP * vec4<f32>(worldPos, 1.0);
}
