// Shared CPU/GPU ABI: CameraUniforms = 96 bytes; TileParams = 32 bytes.
struct CameraUniforms {
  vpMatrix: mat4x4<f32>,
  cameraPosition: vec3<f32>,
  altitude: f32,
  sunDirection: vec3<f32>,
  _depthPadding: f32,
};
struct TileParams {
  uvOffset: vec2<f32>,
  uvScale: vec2<f32>,
  opacity: f32,
  _padding0: f32,
  _padding1: f32,
  _padding2: f32,
};
@group(0) @binding(0) var<uniform> camera: CameraUniforms;
@group(2) @binding(0) var<uniform> tile: TileParams;
