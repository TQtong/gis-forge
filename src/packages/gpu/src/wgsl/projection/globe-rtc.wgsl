// The CPU has already subtracted the Float64 ECEF camera origin.
// Preserve homogeneous finite Reversed-Z coordinates, including vertices behind the eye.
fn projectPosition(worldPos: vec3<f32>) -> vec4<f32> {
  return camera.vpMatrix * vec4<f32>(worldPos, 1.0);
}
