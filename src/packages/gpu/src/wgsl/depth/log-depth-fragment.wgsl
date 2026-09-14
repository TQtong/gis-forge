// Deprecated helper for a HOMOGENEOUS clip vector with nonzero w, not fragment builtin(position).
// Preserve the sign and scale of w; a fixed epsilon changes valid finite projections.
fn geoforge_log_depth_fragment_ndc_z(clip_pos: vec4<f32>) -> f32 {
  return clip_pos.z / clip_pos.w;
}

// Fragment builtin(position).z is already rasterized raw depth. Its w is reciprocal clip w;
// dividing z by this w a second time would corrupt the depth convention.
fn geoforge_fragment_position_depth(position: vec4<f32>) -> f32 {
  return position.z;
}
