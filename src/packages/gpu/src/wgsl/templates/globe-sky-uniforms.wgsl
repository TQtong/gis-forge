// Altitude is at byte 64; vec3 padding starts at byte 80, making the binding 96 bytes.
struct SkyUniforms {
  inverseVP: mat4x4<f32>,
  altitude: f32,
  _pad: vec3<f32>,
};
@group(0) @binding(0) var<uniform> sky: SkyUniforms;
