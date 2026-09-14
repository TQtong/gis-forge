// Adapted from three-geospatial SunNode, Copyright (c) 2024 Shota Matsuda (MIT).
// See public/3d-effects/licenses/three-geospatial-MIT.txt and ATTRIBUTION.md.
// Solar source in linear HDR. Its position and angular extent come from the
// shared UTC ephemeris; atmosphere extinction is applied by the volume stage.
fn globeSolarRadiance(direction: vec3<f32>) -> vec3<f32> {
  let ray = normalize(direction);
  let delta = ray - sky.sunDirectionAndChord.xyz;
  let distanceSquared = dot(delta, delta);
  // Derivatives must be evaluated uniformly, including when the Sun is disabled.
  // Symmetric coverage retains the apparent radius while smoothing pixel edges.
  let width = max(fwidth(distanceSquared), 1e-12);
  let threshold = sky.sunDirectionAndChord.w;
  let coverage = 1.0 - smoothstep(threshold - 0.5 * width, threshold + 0.5 * width, distanceSquared);
  return sky.sunRadianceAndEnabled.rgb * coverage * sky.sunRadianceAndEnabled.a;
}
