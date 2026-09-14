// Fullscreen positions are already in clip space; z=0 is the reversed far endpoint.
fn projectPosition(worldPos: vec3<f32>) -> vec4<f32> {
  return vec4<f32>(worldPos, 1.0);
}

// Reconstruct from the same finite inverse VP: near=1, far=0, with homogeneous division.
fn reconstructSkyRay(ndc: vec2<f32>) -> vec3<f32> {
  let worldFar = sky.inverseVP * vec4<f32>(ndc, 0.0, 1.0);
  let worldNear = sky.inverseVP * vec4<f32>(ndc, 1.0, 1.0);
  return normalize((worldFar.xyz / worldFar.w) - (worldNear.xyz / worldNear.w));
}
