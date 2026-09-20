// Per-frame cloud inputs. The optical frame is camera-relative kilometres,
// while the inverse matrix still uses the engine's column-major convention.
struct CloudFrame {
  inverseVP:mat4x4<f32>,
  cameraKm:vec4<f32>,
  sunDirection:vec4<f32>,
  global:vec4<f32>,
  options:vec4<f32>,
  viewport:vec4<f32>,
  layers:array<vec4<f32>,4>,
  shapes:array<vec4<f32>,4>,
  densityProfiles:array<vec4<f32>,4>,
  weatherRows:array<vec4<f32>,4>,
  // x=frame modulo, y=history valid, z=primary cloud edge scale, w=reserved.
  frame:vec4<f32>,
  correctionKm:vec4<f32>,
  previousVP:mat4x4<f32>,
  previousCameraKm:vec4<f32>,
  previousWindKm:vec4<f32>,
  // Three sun-space Beer shadow cascades. Each row stores the map center (km)
  // in xyz and its square world extent (km) in w.
  shadowCascades:array<vec4<f32>,3>,
};
@group(0) @binding(0) var<uniform> cloudFrame:CloudFrame;
