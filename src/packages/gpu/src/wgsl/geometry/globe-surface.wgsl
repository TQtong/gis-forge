// Geometry owns interpolation and ancestor-tile UV remapping; projection owns clip coordinates.
fn processVertex(input: VertexInput) -> VertexOutput {
  var output: VertexOutput;
  output.clipPosition = projectPosition(input.position);
  output.uv = tile.uvOffset + input.uv * tile.uvScale;
  output.normal = input.normal;
  output.viewDir = -normalize(input.position);
  return output;
}
