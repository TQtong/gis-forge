// Keep the artistic background's legacy varying while reconstructing a linear
// ray for the angularly precise solar source. Normalization follows interpolation.
fn processVertex(input: VertexInput) -> VertexOutput {
  var output: VertexOutput;
  output.clipPosition = projectPosition(input.position);
  let far = sky.inverseVP * vec4<f32>(input.position.xy, 0.0, 1.0);
  let near = sky.inverseVP * vec4<f32>(input.position.xy, 1.0, 1.0);
  output.solarRayDir = far.xyz / far.w - near.xyz / near.w;
  output.rayDir = normalize(output.solarRayDir);
  return output;
}
