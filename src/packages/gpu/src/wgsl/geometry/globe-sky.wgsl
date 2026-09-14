// Preserve the current vertex ray interpolation while migrating shader ownership to L2.
fn processVertex(input: VertexInput) -> VertexOutput {
  var output: VertexOutput;
  output.clipPosition = projectPosition(input.position);
  output.rayDir = reconstructSkyRay(input.position.xy);
  return output;
}
