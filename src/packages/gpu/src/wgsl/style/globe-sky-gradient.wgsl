// Existing artistic gradient, retained until the physical atmosphere stage is integrated.
fn computeColor(input: FragmentInput) -> vec4<f32> {
  let up = normalize(vec3<f32>(0.0, 0.0, 1.0));
  let cosAngle = dot(input.rayDir, up);
  let t = smoothstep(-0.1, 0.3, cosAngle);
  let horizonColor = vec3<f32>(0.7, 0.85, 1.0);
  let zenithColor = vec3<f32>(0.1, 0.3, 0.8);
  let spaceColor = vec3<f32>(0.01, 0.01, 0.03);

  // The 500 km altitude blend preserves the previous transition to the orbital background.
  var skyColor = mix(horizonColor, zenithColor, t);
  let altNorm = clamp(sky.altitude / 500000.0, 0.0, 1.0);
  skyColor = mix(skyColor, spaceColor, altNorm * altNorm);
  return vec4<f32>(skyColor, 1.0);
}
