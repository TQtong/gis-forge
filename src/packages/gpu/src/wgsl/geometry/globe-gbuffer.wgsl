fn processVertex(input: VertexInput) -> VertexOutput {
  var output: VertexOutput;
  output.clipPosition = projectPosition(input.position);
  output.uv = tile.uvOffset + input.uv * tile.uvScale;
  output.normal = input.normal;
  // Previous coordinates use the same world point expressed about the previous camera.
  output.previousClip = camera.previousVP * vec4<f32>(input.position + camera.originDelta, 1.0);
  return output;
}
