// Stars have direction only; w=0 removes camera translation before the RTE projection.
fn projectPosition(direction: vec3<f32>) -> vec4<f32> {
  return stars.vp * vec4<f32>(direction, 0.0);
}
