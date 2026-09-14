// Existing additive shell approximation, not a replacement for precomputed physical scattering.
fn computeColor(input: FragmentInput) -> vec4<f32> {
  let earthR = 6378137.0;
  let atmoR = earthR * 1.025;
  let maxPath = atmoR - earthR;
  let viewDir = normalize(input.posRTE);
  let nDotV = abs(dot(input.normal, viewDir));

  // The tangent clamp bounds the previous shell path approximation at the horizon.
  let pathLen = maxPath / max(nDotV, 0.01);
  let density = clamp(pathLen / (maxPath * 4.0), 0.0, 1.0);
  let atmoColor = vec3<f32>(0.3, 0.5, 1.0);
  return vec4<f32>(atmoColor * density * 0.6, density * 0.4);
}
