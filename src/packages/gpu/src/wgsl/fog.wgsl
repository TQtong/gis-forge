// All fields are packed by FogManager.writeUniforms; size/alignment are 48/16 bytes.
struct FogUniforms {
  fogColor: vec4<f32>,
  fogStart: f32,
  fogEnd: f32,
  fogDensity: f32,
  fogType: u32,
  nearPlane: f32,
  farPlane: f32,
  depthProjection: u32,
  enabled: u32,
};

// color is premultiplied linear RGBA; exact clear depth is sky, not distant geometry.
// Fog depth helpers are supplied with this snippet by FogManager.getWGSLSource().
fn applyFog(color: vec4<f32>, rawDepth: f32, fog: FogUniforms) -> vec4<f32> {
  if (fog.enabled == 0u || !geoforge_has_geometry_depth(rawDepth)) { return color; }
  var viewDistance: f32;
  if (fog.depthProjection == 1u) {
    viewDistance = geoforge_linearize_orthographic_reversed_z_depth(rawDepth, fog.nearPlane, fog.farPlane);
  } else {
    viewDistance = geoforge_linearize_reversed_z_depth(rawDepth, fog.nearPlane, fog.farPlane);
  }
  // Configured ranges refer to real view distance; 1-rawDepth would only work for orthographic depth.
  let normalizedDistance = clamp((viewDistance - fog.nearPlane) / (fog.farPlane - fog.nearPlane), 0.0, 1.0);
  let distanceInFog = clamp((normalizedDistance - fog.fogStart) / (fog.fogEnd - fog.fogStart), 0.0, 1.0);
  let opticalDepth = fog.fogDensity * distanceInFog;
  var transmission = 1.0 - distanceInFog;
  if (fog.fogType == 1u) {
    transmission = exp(-opticalDepth);
  } else if (fog.fogType == 2u) {
    // exp(-16^2) already rounds to zero in f32; branch before squaring to avoid overflow.
    transmission = 0.0;
    if (opticalDepth < 16.0) { transmission = exp(-opticalDepth * opticalDepth); }
  }
  // Retain surface coverage and fog-color opacity; transparent surfaces cannot acquire stray RGB.
  let fogOpacity = (1.0 - transmission) * fog.fogColor.a;
  return vec4<f32>(mix(color.rgb, fog.fogColor.rgb * color.a, fogOpacity), color.a);
}
