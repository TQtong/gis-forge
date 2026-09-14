// Camera prefix remains compatible with the forward surface and atmosphere.
// The 192-byte frame block adds previous RTE projection and a CPU-double origin delta.
struct CameraUniforms {
  vpMatrix: mat4x4<f32>,
  cameraPosition: vec3<f32>, altitude: f32,
  sunDirection: vec3<f32>, _depthPadding: f32,
  previousVP: mat4x4<f32>,
  originDelta: vec3<f32>, historyValid: f32,
  physicalSize: vec2<f32>, _motionPadding: vec2<f32>,
};
@group(0) @binding(0) var<uniform> camera: CameraUniforms;
