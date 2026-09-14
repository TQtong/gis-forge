struct CompositorLayer {
  // near, far, priority, projection (0 perspective, 1 orthographic).
  clip: vec4f,
  // x: straight alpha (1) or premultiplied (0).
  flags: vec4f,
}
struct CompositorUniform {
  // x: input count; y: shared metric distance scale for OIT weighting only.
  header: vec4f,
  layers: array<CompositorLayer, 8>,
}
@group(0) @binding(0) var<uniform> compositor_params: CompositorUniform;
fn comp_premultiply(color: vec4f, straight: f32) -> vec4f {
  let alpha = clamp(color.a, 0.0, 1.0);
  if (straight == 1.0) { return vec4f(color.rgb * alpha, alpha); }
  return vec4f(color.rgb, alpha);
}
