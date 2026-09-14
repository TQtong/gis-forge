// IEC sRGB transfer functions; lighting stays linear until the final display pass.
fn globeSRGBToLinear(value: vec3<f32>) -> vec3<f32> {
  let nonnegative = max(value, vec3<f32>(0.0));
  return select(pow((nonnegative + 0.055) / 1.055, vec3<f32>(2.4)),
    nonnegative / 12.92, nonnegative <= vec3<f32>(0.04045));
}
fn globeLinearToSRGB(value: vec3<f32>) -> vec3<f32> {
  let nonnegative = max(value, vec3<f32>(0.0));
  return select(1.055 * pow(nonnegative, vec3<f32>(1.0 / 2.4)) - 0.055,
    nonnegative * 12.92, nonnegative <= vec3<f32>(0.0031308));
}
