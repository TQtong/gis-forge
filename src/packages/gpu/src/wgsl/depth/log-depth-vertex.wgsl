// Deprecated uniform layout retained for old modules. The camera supplies finite Reversed-Z.
struct GeoForgeLogDepthParams {
  near: f32,
  far: f32,
  log_c: f32,
  _pad: f32,
}

// Preserve all clip components, including negative w for points behind the eye.
// p is intentionally unused: this compatibility hook cannot re-enable logarithmic depth.
fn geoforge_log_depth_vertex_clip(clip_in: vec4<f32>, p: GeoForgeLogDepthParams) -> vec4<f32> {
  return clip_in;
}
