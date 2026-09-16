// The fragment result is ignored by a depth-only pipeline, but a complete
// fragment entry keeps the assembled shader valid on implementations that
// require a fragment stage descriptor.
fn shadowFragmentColor() -> vec4<f32> {
  return vec4<f32>(1.0);
}
