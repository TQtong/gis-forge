// EDL neighbor occlusion: closer neighbors shade the current surface (Boucheny/Ribes, Kitware 2011).
// Uniform size 32 bytes. Color is linear premultiplied RGBA; opacity scales all four components.
struct EDLUniforms {
  screenSize: vec2f,
  strength: f32,
  radius: f32,
  opacity: f32,
  nearPlane: f32,
  farPlane: f32,
  orthographic: f32,
};
@group(0) @binding(0) var color_tex: texture_2d<f32>;
@group(0) @binding(1) var depth_tex: texture_depth_2d;
@group(0) @binding(2) var<uniform> u: EDLUniforms;
const EDL_NEIGHBORS = array<vec2f, 8>(vec2f(1,0), vec2f(0.70710678,0.70710678),
  vec2f(0,1), vec2f(-0.70710678,0.70710678), vec2f(-1,0), vec2f(-0.70710678,-0.70710678),
  vec2f(0,-1), vec2f(0.70710678,-0.70710678));

fn edl_log_distance(depth: f32) -> f32 {
  var distance: f32;
  if (u.orthographic == 1.0) {
    distance = geoforge_linearize_orthographic_reversed_z_depth(depth, u.nearPlane, u.farPlane);
  } else {
    distance = geoforge_linearize_reversed_z_depth(depth, u.nearPlane, u.farPlane);
  }
  return log2(distance);
}
@fragment fn fs_main(input: VertexOutput) -> @location(0) vec4f {
  let pixel = vec2i(input.position.xy);
  let base = textureLoad(color_tex, pixel, 0) * u.opacity;
  let centerDepth = textureLoad(depth_tex, pixel, 0);
  if (!geoforge_has_geometry_depth(centerDepth) || u.strength == 0.0 || u.radius == 0.0) { return base; }
  let centerLog = edl_log_distance(centerDepth);
  var response = 0.0;
  for (var i = 0u; i < 8u; i++) {
    let neighborPosition = vec2f(pixel) + vec2f(0.5) + EDL_NEIGHBORS[i] * u.radius;
    // Do not clamp to the texture edge: an off-screen neighbor provides no evidence of occlusion.
    if (any(neighborPosition < vec2f(0.0)) || any(neighborPosition >= u.screenSize)) { continue; }
    let neighborDepth = textureLoad(depth_tex, vec2i(neighborPosition), 0);
    if (!geoforge_has_geometry_depth(neighborDepth)) { continue; }
    response += max(0.0, centerLog - edl_log_distance(neighborDepth));
  }
  // Saturate each nonnegative factor before multiplying; exp(-104) already underflows in f32.
  var opticalDepth: f32;
  if (u.strength <= 1.0) {
    opticalDepth = min(response * (300.0 / 8.0) * u.strength, 104.0);
  } else {
    opticalDepth = min(response * (300.0 / 8.0), 104.0 / u.strength) * u.strength;
  }
  return vec4f(base.rgb * exp(-opticalDepth), base.a);
}
