// Deprecated ShaderAssembler feature. The projection already encodes finite Reversed-Z.
// Never remap clip.z or clamp clip.w: consumers use the matching inverse projection.
fn gf_log_depth_modify_clip_z(clip: vec4<f32>) -> vec4<f32> {
  return clip;
}
