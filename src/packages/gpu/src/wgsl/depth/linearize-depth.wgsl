// Inputs are valid depth samples and validated finite camera clips, 0 < near < far.
// Exact clear depth is background; no positive epsilon may erase distant geometry.
fn geoforge_has_geometry_depth(depth_sample: f32) -> bool {
  return depth_sample > 0.0 && depth_sample <= 1.0;
}

// Positive distance for finite Reversed-Z perspective. At clear depth return far;
// callers separately test geometry presence. Endpoint branches avoid underflowing near/far ratios.
fn geoforge_linearize_reversed_z_depth(depth_sample: f32, near: f32, far: f32) -> f32 {
  if (depth_sample == 0.0) { return far; }
  if (depth_sample == 1.0) { return near; }
  // Factor near*far to avoid overflow while retaining the small-depth slope.
  return near / (near / far + depth_sample * (1.0 - near / far));
}

// Factored weights avoid near-end cancellation for large orthographic clip ratios.
fn geoforge_linearize_orthographic_reversed_z_depth(depth_sample: f32, near: f32, far: f32) -> f32 {
  // Explicit branches preserve endpoints even when a driver reassociates the interpolation.
  if (depth_sample == 0.0) { return far; }
  if (depth_sample == 1.0) { return near; }
  return near * depth_sample + far * (1.0 - depth_sample);
}

// Deprecated finite perspective alias. log_c no longer changes stored depth.
fn geoforge_linearize_log_reversed_z(depth_sample: f32, near: f32, far: f32, log_c: f32) -> f32 {
  return geoforge_linearize_reversed_z_depth(depth_sample, near, far);
}
