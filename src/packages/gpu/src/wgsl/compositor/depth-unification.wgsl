// Stored depth is finite Reversed-Z. clip.w selects perspective (0) or orthographic (1).
fn comp_view_distance(depth_sample: f32, clip: vec4f) -> f32 {
  if (clip.w == 1.0) {
    return geoforge_linearize_orthographic_reversed_z_depth(depth_sample, clip.x, clip.y);
  }
  return geoforge_linearize_reversed_z_depth(depth_sample, clip.x, clip.y);
}
