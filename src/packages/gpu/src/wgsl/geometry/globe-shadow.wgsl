// Shadow casters use the position stream only; normals and UVs remain in the
// shared 32-byte RTC vertex ABI but are intentionally not fetched by this pass.
fn processShadowVertex(position: vec3<f32>) -> vec3<f32> {
  return position;
}
