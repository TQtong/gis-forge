// Weighted blended OIT: McGuire/Bavoil, with metric depth and a bounded eight-layer weight.
// Source: https://casual-effects.blogspot.com/2015/03/implemented-weighted-blended-order.html
// Dividing all weights by eight preserves the mean and bounds rgba16float accumulation.
@group(0) @binding(1) var layer_color: texture_2d<f32>;
@group(0) @binding(2) var layer_depth: texture_depth_2d;
@group(0) @binding(3) var opaque_metric: texture_2d<f32>;
struct OitOutput { @location(0) accum: vec4f, @location(1) reveal: f32 }
@fragment fn fs_main(input: VertexOutput) -> OitOutput {
  let pixel = vec2i(input.position.xy);
  let depth_sample = textureLoad(layer_depth, pixel, 0);
  if (!geoforge_has_geometry_depth(depth_sample)) { discard; }
  let p = compositor_params.layers[0];
  let distance = comp_view_distance(depth_sample, p.clip);
  let opaque = textureLoad(opaque_metric, pixel, 0).xy;
  if (opaque.x > 0.0 && (distance > opaque.x || (distance == opaque.x && p.clip.z < opaque.y))) { discard; }
  let color = comp_premultiply(textureLoad(layer_color, pixel, 0), p.flags.x);
  if (color.a == 0.0) { discard; }
  // Weight uses common metric distance, independent of each input's near/far interval.
  let scale = compositor_params.header.y;
  var ratio: f32;
  if (distance > scale) { let r = scale / distance; ratio = r / (1.0 + r); }
  else { ratio = 1.0 / (1.0 + distance / scale); }
  let weight = max(0.01, ratio * ratio * ratio) / 8.0;
  return OitOutput(vec4f(color.rgb, color.a) * weight, color.a);
}
