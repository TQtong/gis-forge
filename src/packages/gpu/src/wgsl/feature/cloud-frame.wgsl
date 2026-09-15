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
};
@group(0) @binding(0) var<uniform> cloudFrame:CloudFrame;
