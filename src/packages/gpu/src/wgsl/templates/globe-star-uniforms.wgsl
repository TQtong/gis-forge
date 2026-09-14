// Group 0 is the existing 224-byte celestial block; group 1 is this 128-byte layer block.
struct StarUniforms {
  vp: mat4x4<f32>,
  eciToECEF: mat3x3<f32>,
  // Physical width/height and normalized zero-magnitude flux per pixel solid angle.
  viewportAndFlux: vec4<f32>,
};
@group(1) @binding(0) var<uniform> stars: StarUniforms;
