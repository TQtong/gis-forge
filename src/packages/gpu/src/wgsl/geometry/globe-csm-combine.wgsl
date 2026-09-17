fn processVertex(input: VertexInput) -> VertexOutput {
  let x = f32((input.index << 1u) & 2u);
  let y = f32(input.index & 2u);
  var output: VertexOutput;
  output.clipPosition = projectPosition(vec3<f32>(x * 2.0 - 1.0, y * 2.0 - 1.0, 0.0));
  return output;
}
