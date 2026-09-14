// Keep the 32-byte RTC position/normal/UV vertex ABI shared with the Globe shell mesh.
fn processVertex(input: VertexInput) -> VertexOutput {
  var output: VertexOutput;
  output.clipPosition = projectPosition(input.position);
  output.posRTE = input.position;
  output.normal = input.normal;
  return output;
}
