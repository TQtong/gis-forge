fn processVertex(input: VertexInput) -> VertexOutput {
  var output: VertexOutput;
  let ray = normalize(stars.eciToECEF * normalize(input.direction));
  let clip = projectPosition(ray);
  // Entire instances behind the observer collapse outside the viewport.
  output.clipPosition = vec4<f32>(2.0, 2.0, 0.0, 1.0);
  output.center = vec2<f32>(0.0); output.radiance = vec3<f32>(0.0);
  if (clip.w <= 0.0) { return output; }
  let corners = array<vec2<f32>, 6>(vec2<f32>(-1.0,-1.0),vec2<f32>(1.0,-1.0),vec2<f32>(-1.0,1.0),
    vec2<f32>(-1.0,1.0),vec2<f32>(1.0,-1.0),vec2<f32>(1.0,1.0));
  let ndc = clip.xy / clip.w;
  output.center = (ndc * vec2<f32>(0.5,-0.5) + 0.5) * stars.viewportAndFlux.xy;
  output.clipPosition = vec4<f32>(ndc + corners[input.vertexIndex] * 2.0 / stars.viewportAndFlux.xy, 0.0, 1.0);
  // Catalog stores visual magnitude in [-2,8] and already-linear RGB.
  let magnitude = input.photometry.x * 10.0 - 2.0;
  // Exact perspective solid-angle density at this ray includes the cos^3 off-axis factor.
  let inverseSolidAngle = stars.viewportAndFlux.z / (clip.w * clip.w * clip.w);
  output.radiance = min(vec3<f32>(65504.0), input.photometry.yzw * pow(10.0,-0.4*magnitude) * inverseSolidAngle);
  return output;
}
