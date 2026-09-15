fn processVertex(input: VertexInput) -> VertexOutput {
  var output: VertexOutput;
  output.clipPosition = projectPosition(input.position);
  // Remove the current projection offset before writing the unjittered velocity UV.
  let unjitteredNDC = output.clipPosition.xy / output.clipPosition.w - camera.jitterNDC;
  output.currentUV = unjitteredNDC * vec2<f32>(0.5, -0.5) + vec2<f32>(0.5);
  output.uv = tile.uvOffset + input.uv * tile.uvScale;
  output.normal = input.normal;
  // Previous coordinates use the same world point expressed about the previous camera.
  output.previousClip = camera.previousVP * vec4<f32>(input.position + camera.originDelta, 1.0);
  return output;
}
